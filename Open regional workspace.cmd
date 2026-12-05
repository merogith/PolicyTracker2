@echo off
setlocal
cd /d "%~dp0"
set "regional_runtime=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies"
if exist "%regional_runtime%\node\bin\node.exe" set "PATH=%regional_runtime%\node\bin;%PATH%"
if exist "%regional_runtime%\native\poppler\Library\bin\pdftoppm.exe" set "PATH=%regional_runtime%\native\poppler\Library\bin;%PATH%"
if not defined REGIONAL_TESSERACT_PATH if exist "%ProgramFiles%\Tesseract-OCR\tesseract.exe" set "REGIONAL_TESSERACT_PATH=%ProgramFiles%\Tesseract-OCR\tesseract.exe"
if not defined REGIONAL_TESSERACT_PATH if exist "%~dp0..\PolicyTracker\.venv\ocr\tesseract.exe" set "REGIONAL_TESSERACT_PATH=%~dp0..\PolicyTracker\.venv\ocr\tesseract.exe"
if exist ".venv\Scripts\python.exe" (
  call :launch ".venv\Scripts\python.exe"
) else if exist "%regional_runtime%\python\python.exe" (
  call :launch "%regional_runtime%\python\python.exe"
) else (
  call :launch py -3
)
if errorlevel 1 pause
exit /b

:launch
%* -c "import sys; sys.exit(sys.version_info < (3,10))" 2>nul
if errorlevel 1 (
  echo Install Python 3.10 or later, then open this file again.
  exit /b 1
)
%* -c "import pypdf; assert 6 <= int(pypdf.__version__.split('.')[0]) < 7" 2>nul
if errorlevel 1 (
  echo Installing the PDF reader in the project's .venv folder.
  %* -m venv .venv || exit /b 1
  ".venv\Scripts\python.exe" -m pip install -r regional\requirements-intake.txt || exit /b 1
  ".venv\Scripts\python.exe" -m regional.intake --open
) else (
  %* -m regional.intake --open
)
exit /b %errorlevel%
