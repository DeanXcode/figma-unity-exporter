@echo off
setlocal
set "BRIDGE=%~dp0bridge\FigmaUnityBridge.exe"
if not exist "%BRIDGE%" set "BRIDGE=%~dp0bridge\publish-self-contained\FigmaUnityBridge.exe"
if not exist "%BRIDGE%" set "BRIDGE=%~dp0bridge\bin\Release\net8.0-windows\FigmaUnityBridge.exe"

if not exist "%BRIDGE%" (
  echo Bridge not found. Use a release package or build from source:
  echo   dotnet build bridge\FigmaUnityBridge.csproj -c Release
  pause
  exit /b 1
)

if "%~1"=="" (
  start "" "%BRIDGE%"
) else (
  start "" "%BRIDGE%" --project "%~1"
)
