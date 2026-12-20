@echo off
rem 움직임 추정기 방식 비교 -> flog.txt
cd /d %~dp0
set PYTHONIOENCODING=utf-8
set M=C:\Users\1\fbbench\models\rife_v2\rife_v4.16_lite.onnx
echo START > flog.txt
python flowtest.py %M% f1 1 >> flog.txt 2>&1
python flowtest.py %M% f2 2 >> flog.txt 2>&1
python flowtest.py %M% f3 3 >> flog.txt 2>&1
python flowtest.py %M% f4 4 >> flog.txt 2>&1
set MODE=raw
python flowtest.py %M% f1r 1 >> flog.txt 2>&1
python summ.py base r416l f1 f1r f2 f3 f4 >> flog.txt 2>&1
echo DONE >> flog.txt
