# 只把明确列出的运行文件放入部署包，排除本地数据库、配置和账号密钥。
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = Split-Path -Parent $PSScriptRoot
$output = Join-Path $root 'outputs/cloud'
New-Item -ItemType Directory -Force -Path $output | Out-Null
$project = Get-Content -LiteralPath (Join-Path $root 'project.config.json') -Raw -Encoding utf8 | ConvertFrom-Json
$envId = node -p "require(process.argv[1]).env" (Join-Path $root 'miniprogram/config.js')
if ($envId -notmatch '^[a-z0-9-]+$' -or $project.appid -notmatch '^wx[0-9a-f]{16}$') { throw '请检查环境 ID 和小程序 AppID' }

function Write-CloudEntry($archive, $name, $content) {
  $writer = [IO.StreamWriter]::new($archive.CreateEntry($name).Open(), [Text.UTF8Encoding]::new($false))
  try { $writer.Write($content) } finally { $writer.Dispose() }
}
foreach ($name in 'laidian','laidian-worker') {
  $files = @{
    'package.json'='cloud/package.json'
    'package-lock.json'='cloud/package-lock.json'
  }
  foreach ($file in 'cloud/runtime.js','cloud/service.js','server/shared.js','server/providers.js',
    'miniprogram/lib/areas.js','miniprogram/lib/points.js','miniprogram/lib/model.js','miniprogram/lib/geo.js') {
    $files[$file]=$file
  }
  if ($name -eq 'laidian') {
    $files['index.js']='cloud/entry.js'
  } else {
    $files['cloud/worker.js']='cloud/worker.js'
    $files['Dockerfile']='cloud/Dockerfile'
  }
  $path = Join-Path $output "$name.zip"
  $stream = [IO.File]::Open($path,[IO.FileMode]::Create)
  try {
    $zip = [IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create)
    try {
      foreach ($item in $files.GetEnumerator()) {
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Join-Path $root $item.Value),$item.Key) | Out-Null
      }
      Write-CloudEntry $zip 'identity.json' (@{appid=$project.appid} | ConvertTo-Json -Compress)
      Write-CloudEntry $zip 'miniprogram/config.js' "module.exports={env:'$envId'}"
    } finally { $zip.Dispose() }
  } finally { $stream.Dispose() }
  Write-Output $path
}
