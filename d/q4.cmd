@echo off
cd /d C:\Users\1\fbbench\bench
set PYTHONIOENCODING=utf-8
set SC=scenes_hd
python worst.py h960a3 1 > q4.log 2>&1
python worst.py h960 1 >> q4.log 2>&1
echo DONE >> q4.log
