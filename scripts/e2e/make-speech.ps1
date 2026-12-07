# Generates the E2E test recordings with Windows' built-in text-to-speech (16 kHz mono 16-bit WAV).
param([string]$Out = "$PSScriptRoot\..\..\node_modules\.vf-test\speech")
Add-Type -AssemblyName System.Speech
New-Item -ItemType Directory -Force $Out | Out-Null
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)

function Say([string]$name, [string]$ssmlBody, [int]$rate = 0) {
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $s.Rate = $rate
  $s.SetOutputToWaveFile((Join-Path $Out "$name.wav"), $fmt)
  $s.SpeakSsml("<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><break time='400ms'/>$ssmlBody<break time='500ms'/></speak>")
  $s.Dispose()
}

Say 'pauses' "I want to send a quick update to the team.<break time='900ms'/>The new design is ready for review.<break time='800ms'/>Please leave your comments by Friday."
Say 'commands' "Hi Sarah, new line, thanks for the notes.<break time='300ms'/> New paragraph. I will send the draft tomorrow."
Say 'scratch' "Let's meet at the cafe.<break time='300ms'/> Scratch that.<break time='300ms'/> Let's meet at the office at noon."
Say 'midpause' "I think we should<break time='800ms'/>move the launch to next week."
Say 'short' "Sounds good."
Say 'long' ("Here is the plan for the quarter.<break time='350ms'/>First, we will finish the mobile app and ship it to the store by the end of next month.<break time='300ms'/>" +
  "Second, the support team will move to the new help desk, which should cut our response time in half.<break time='300ms'/>" +
  "Third, marketing will run two campaigns, one for students and one for small businesses.<break time='350ms'/>" +
  "We also need to hire two engineers and one designer.<break time='300ms'/>Budget is approved for all three roles.<break time='300ms'/>" +
  "Finally, please send me your weekly reports every Friday afternoon, so I can share a summary with the board on Monday morning.")

# Silence with faint room noise (no speech at all).
$sr = 16000; $n = $sr * 3
$bytes = New-Object byte[] (44 + $n * 2)
$hdr = [System.Text.Encoding]::ASCII
[Array]::Copy($hdr.GetBytes('RIFF'), 0, $bytes, 0, 4); [BitConverter]::GetBytes([int](36 + $n * 2)).CopyTo($bytes, 4)
[Array]::Copy($hdr.GetBytes('WAVEfmt '), 0, $bytes, 8, 8); [BitConverter]::GetBytes([int]16).CopyTo($bytes, 16)
[BitConverter]::GetBytes([int16]1).CopyTo($bytes, 20); [BitConverter]::GetBytes([int16]1).CopyTo($bytes, 22)
[BitConverter]::GetBytes([int]$sr).CopyTo($bytes, 24); [BitConverter]::GetBytes([int]($sr * 2)).CopyTo($bytes, 28)
[BitConverter]::GetBytes([int16]2).CopyTo($bytes, 32); [BitConverter]::GetBytes([int16]16).CopyTo($bytes, 34)
[Array]::Copy($hdr.GetBytes('data'), 0, $bytes, 36, 4); [BitConverter]::GetBytes([int]($n * 2)).CopyTo($bytes, 40)
$rnd = New-Object System.Random 7
for ($i = 0; $i -lt $n; $i++) { [BitConverter]::GetBytes([int16]$rnd.Next(-60, 60)).CopyTo($bytes, 44 + $i * 2) }
[IO.File]::WriteAllBytes((Join-Path $Out 'silence.wav'), $bytes)

Get-ChildItem $Out -Filter *.wav | ForEach-Object { "{0,-12} {1,6:N1} s" -f $_.BaseName, (($_.Length - 44) / 32000) }
