@echo off
rem Removes Klyne and everything it saved on this PC. Runs from a temp copy so it can delete its own folder.
if /i not "%~1"=="--run" (
  copy /y "%~f0" "%TEMP%\Uninstall-Klyne.bat" >nul
  start "" "%TEMP%\Uninstall-Klyne.bat" --run
  exit /b
)
title Uninstall Klyne
color 0F
echo.
echo   ==================================================
echo      Uninstall Klyne
echo   ==================================================
echo.
echo   This removes Klyne completely: the app, Jarvis, his memory and settings,
echo   your saved keys, the live themes, the shortcuts and the start-with-Windows entry.
echo.
choice /c YN /m "  Remove Klyne and everything it saved on this PC"
if errorlevel 2 (
  echo.
  echo   Nothing was removed.
  timeout /t 3 >nul
  exit /b
)
echo.
echo   [1/5] Closing Klyne and its helpers...
taskkill /im TVHub.exe /f >nul 2>&1
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and ($_.CommandLine -like '*\Programs\TV Hub\*' -or $_.CommandLine -like '*\AppData\Local\TVHub\*') -and $_.ProcessId -ne $PID } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1
timeout /t 2 /nobreak >nul

echo   [2/5] Turning off start with Windows...
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "Klyne" /f >nul 2>&1
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "TVHub" /f >nul 2>&1
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "Fracture" /f >nul 2>&1
for %%T in ("Klyne HidHide on" "Klyne HidHide off") do schtasks /delete /tn %%T /f >nul 2>&1

echo   [3/5] Removing shortcuts...
powershell -NoProfile -ExecutionPolicy Bypass -Command "foreach($f in @([Environment]::GetFolderPath('Desktop'),[Environment]::GetFolderPath('Programs'),[Environment]::GetFolderPath('Startup'))){ foreach($n in 'Klyne.lnk','Fracture.lnk','TV Hub.lnk'){ $p=Join-Path $f $n; if(Test-Path $p){ Remove-Item $p -Force } } }" >nul 2>&1

echo   [4/5] Deleting Klyne's files, Jarvis's memory and settings...
rmdir /s /q "%LOCALAPPDATA%\Programs\TV Hub" >nul 2>&1
rmdir /s /q "%LOCALAPPDATA%\TVHub" >nul 2>&1
if exist "%LOCALAPPDATA%\Programs\TV Hub" (timeout /t 3 /nobreak >nul & rmdir /s /q "%LOCALAPPDATA%\Programs\TV Hub" >nul 2>&1)
if exist "%LOCALAPPDATA%\TVHub" (timeout /t 3 /nobreak >nul & rmdir /s /q "%LOCALAPPDATA%\TVHub" >nul 2>&1)

echo   [5/5] Removing it from Windows' installed apps...
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Klyne" /f >nul 2>&1

echo.
if exist "%LOCALAPPDATA%\Programs\TV Hub" (
  echo   Almost done: a few files were still in use. Restart the PC and run this again to finish.
) else (
  echo   Klyne is gone. Nothing of it is left on this PC.
)
echo.
echo   One thing only you can remove: the "TV Mode" extension in Chrome.
echo   Chrome's Extensions page is opening - click Remove on its card.
start "" chrome "chrome://extensions" >nul 2>&1
echo.
echo   Press any key to close this window.
pause >nul
(goto) 2>nul & del "%~f0"
