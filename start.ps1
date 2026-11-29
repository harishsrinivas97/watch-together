# Start Watch Together (Backend + Frontend)
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$root\backend'; node src/server.js"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$root\frontend'; node ./node_modules/vite/bin/vite.js"

Write-Host "Watch Together started! Open http://localhost:5173" -ForegroundColor Green
