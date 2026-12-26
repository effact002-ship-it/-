@echo off
cd /d C:\Users\1\fbbench\bench
set PYTHONIOENCODING=utf-8
set SC=scenes_hd& set KS=0.2,0.4,0.6,0.8
set M=C:\Users\1\fbbench\models\rife_v2
echo START > q5.log
python rife_bench.py %M%\rife_v4.16_lite.onnx o416l 2 >> q5.log 2>&1
python rife_bench.py %M%\rife_v4.25.onnx o425 2 >> q5.log 2>&1
python rife_bench.py %M%\rife_v4.26.onnx o426 2 >> q5.log 2>&1
python rife_bench.py %M%\rife_v4.22.onnx o422 2 >> q5.log 2>&1
python rife_bench.py %M%\rife_v4.25.onnx o425f 1 >> q5.log 2>&1
python summ.py h960a3 o416l o425 o426 o422 o425f >> q5.log 2>&1
echo DONE >> q5.log
