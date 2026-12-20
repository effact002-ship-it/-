@echo off
rem RIFE 모델 비교: rb.cmd -> rlog.txt
cd /d %~dp0
set PYTHONIOENCODING=utf-8
set M=C:\Users\1\fbbench\models\rife_v2
echo START > rlog.txt
python rife_bench.py %M%\rife_v4.25_lite.onnx r425l >> rlog.txt 2>&1
python rife_bench.py %M%\rife_v4.25.onnx r425 >> rlog.txt 2>&1
python rife_bench.py %M%\rife_v4.22_lite.onnx r422l >> rlog.txt 2>&1
python rife_bench.py %M%\rife_v4.26.onnx r426 >> rlog.txt 2>&1
python rife_bench.py %M%\rife_v4.16_lite.onnx r416l >> rlog.txt 2>&1
python rife_bench.py %M%\rife_v4.25_lite.onnx r425l_h 2 >> rlog.txt 2>&1
python summ.py base r425l r425 r422l r426 r416l r425l_h >> rlog.txt 2>&1
echo DONE >> rlog.txt
