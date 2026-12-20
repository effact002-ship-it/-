@echo off
rem 사용: bg.cmd 이름1 이름2 ...  -> 백그라운드로 채점, 결과는 log.txt (끝나면 DONE 줄)
cd /d %~dp0
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
set PYTHONIOENCODING=utf-8
echo START %* > log.txt
node gpurun.js %* >> log.txt 2>&1
python summ.py %* >> log.txt 2>&1
echo DONE >> log.txt
