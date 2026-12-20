@echo off
cd /d %~dp0
set PYTHONIOENCODING=utf-8
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
echo START > smlog.txt
if not exist test.webm python mkvid.py walk >> smlog.txt 2>&1
node smoke.js 2>&1 | findstr /v "READ-usage" >> smlog.txt
echo DONE >> smlog.txt
