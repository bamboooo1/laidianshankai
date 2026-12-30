-- 在目标环境的 PostgreSQL SQL 编辑器执行。可重复运行，不清空现有数据。
begin;
create schema if not exists laidian;
revoke all on schema laidian from public, anon, authenticated;
grant usage on schema laidian to service_role;

create table if not exists laidian.reports (
  station_id integer not null, latitude numeric(9,6) not null, longitude numeric(9,6) not null,
  method text not null, accuracy integer, day date not null,
  primary key (station_id,latitude,longitude,method)
);
create table if not exists laidian.watches (
  uid text primary key, ticket uuid not null unique, key integer not null, target integer not null,
  state text not null, until bigint not null, message text default '', claimed bigint
);
create table if not exists laidian.worker (
  id integer primary key check(id=1), heartbeat bigint not null, template text not null
);
create table if not exists laidian.samples (
  id integer primary key, at bigint default 0, quick boolean, ports jsonb default '[]',
  lease uuid, retry bigint default 0
);
revoke all on all tables in schema laidian from public, anon, authenticated;
grant select,insert,update,delete on all tables in schema laidian to service_role;

-- 仅服务端通过 PostgREST 调用，客户端没有表或函数访问权。
create or replace function public.laidian_service(op text, p jsonb) returns jsonb
language plpgsql security invoker set search_path = pg_catalog, laidian as $$
declare
  ms bigint := floor(extract(epoch from clock_timestamp())*1000);
  person text := p->>'uid';
  tpl text;
  w watches;
  s samples;
  station integer;
  fast boolean := (p->>'quick')::boolean;
  todo integer := case when fast then 8 else 4 end;
  result jsonb := '[]';
begin
  if op='check' then return '{"ready":true}'; end if;
  if op='report' then
    insert into reports select * from jsonb_populate_record(null::reports,p) on conflict do nothing;
    return '{"pending":true}';
  end if;
  if op='take' then
    -- 短租约合并不同实例的同时查询。只认领本次能完成的一批，函数返回后不依赖后台执行。
    for station in select value::integer from jsonb_array_elements_text(p->'ids') loop
      select * into s from samples where id=station;
      if found and s.at>ms-60000 and (fast or not s.quick)
         and (not (p->>'force')::boolean or s.at>ms-30000) then
        result:=result||jsonb_build_object('id',station,'at',s.at,'ports',s.ports);
      elsif found and s.retry>ms and s.lease is null then
        result:=result||jsonb_build_object('id',station,'at',0,'ports','[]'::jsonb);
      elsif todo>0 and pg_try_advisory_xact_lock(741,station) then
        insert into samples(id,lease,retry) values(station,(p->>'lease')::uuid,ms+55000)
        on conflict(id) do update set lease=excluded.lease,retry=excluded.retry
          where samples.retry<=ms and samples.at=coalesce(s.at,0);
        if found then
          todo:=todo-1;
          result:=result||jsonb_build_object('id',station,'take',true);
        end if;
      end if;
    end loop;
    return result;
  end if;
  if op='save' then
    update samples a set at=r.at,ports=r.ports,quick=fast,lease=null,
      retry=case when r.at=0 then ms+30000 else 0 end
      from jsonb_to_recordset(p->'rows') as r(id int,at bigint,ports jsonb)
      where a.id=r.id and a.lease=(p->>'lease')::uuid;
    return '{}';
  end if;
  if op='poll' then
    update watches set state='failed' where state='sending' and claimed<ms-120000;
    update watches set state='expired' where state='active' and until<=ms;
    delete from watches where until<ms-86400000;
    insert into worker values(1,ms,p->>'template') on conflict(id)
      do update set heartbeat=ms,template=excluded.template;
    return coalesce((select jsonb_agg(watches order by until) from watches where state='active'),'[]');
  end if;
  if op='claim' then
    update watches set state='sending',claimed=ms where ticket=(p->>'ticket')::uuid
      and state='active' and until>ms and (p->>'at')::bigint>ms-60000
      and (p->>'at')::bigint>=until-7200000;
    return jsonb_build_object('claimed',found);
  end if;
  if op='finish' then
    update watches set state=p->>'state',message=p->>'message'
      where ticket=(p->>'ticket')::uuid and state='sending';
    return '{}';
  end if;
  select template into tpl from worker where heartbeat>ms-150000;
  if op='start' then
    if tpl is null or tpl is distinct from p->>'template' then
      return '{"error":"提醒服务暂不可用，请刷新后再试"}';
    end if;
    insert into watches(uid,ticket,key,target,state,until)
      values(person,(p->>'ticket')::uuid,(p->>'key')::integer,(p->>'target')::integer,'active',ms+7200000)
      on conflict(uid) do update set ticket=excluded.ticket,key=excluded.key,target=excluded.target,
        state='active',until=excluded.until,message='',claimed=null
      where watches.state not in ('active','sending') or (watches.state='active' and watches.until<=ms);
    if not found then return '{"error":"已有提醒，请先取消"}'; end if;
  elsif op='cancel' then
    delete from watches where uid=person and state<>'sending';
    if not found and exists(select 1 from watches where uid=person and state='sending') then
      return '{"error":"正在发送提醒，请稍后刷新"}';
    end if;
  elsif op<>'watch' then raise exception '未知操作';
  end if;
  select * into w from watches where uid=person;
  return jsonb_build_object('watch',case when found then to_jsonb(w)-'uid'-'ticket'-'claimed' end,'template',tpl);
end;
$$;
revoke all on function public.laidian_service(text,jsonb) from public, anon, authenticated;
grant execute on function public.laidian_service(text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
