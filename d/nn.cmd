@echo off
cd /d %~dp0
set PYTHONIOENCODING=utf-8
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
set "FB_ENGINE=%~dp0frameboost.js"
set "RIFE_JS=%~dp0rife_gl.js"
echo START > nnlog.txt
set NN=
set OUTTAG=cls
node gpurun.js base >> nnlog.txt 2>&1
set "NN=C:\Users\1\fbbench\rife"
set PRESET=high
set OUTTAG=nnh
node gpurun.js base >> nnlog.txt 2>&1
set PRESET=balanced
set OUTTAG=nnb
node gpurun.js base >> nnlog.txt 2>&1
set PRESET=saver
set OUTTAG=nns
node gpurun.js base >> nnlog.txt 2>&1
python summ.py cls nnh nnb nns >> nnlog.txt 2>&1
echo DONE >> nnlog.txt
