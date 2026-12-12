# OCR a screenshot using Windows.Media.Ocr (built into Windows 10/11)
param([Parameter(Mandatory=$true)][string]$Path)

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType=WindowsRuntime]

# Helper: await WinRT async operations from PowerShell
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
Function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}

$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bmp = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

$lang = $null
foreach ($code in @('en-US','en-GB')) {
  $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language $code))
  if ($eng) { $lang = $eng; break }
}
if (-not $lang) { $lang = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }

$result = Await ($lang.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
Write-Output ("=== {0} ({1}x{2}) ===" -f (Split-Path $Path -Leaf), $bmp.PixelWidth, $bmp.PixelHeight)
foreach ($line in $result.Lines) {
  $words = ($line.Words | ForEach-Object { $_.Text }) -join ' '
  # Record bounding boxes of first/last word for layout hints
  $n = [int]$line.Words.Size
  $first = $line.Words[0]; $last = $line.Words[$n-1]
  Write-Output ("[{0},{1} -> {2},{3}] {4}" -f [int]$first.BoundingRect.X, [int]$first.BoundingRect.Y, [int]($last.BoundingRect.X+$last.BoundingRect.Width), [int]($first.BoundingRect.Y+$first.BoundingRect.Height), $words)
}