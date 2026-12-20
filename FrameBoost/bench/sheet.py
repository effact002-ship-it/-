import sys, os, cv2, numpy as np
ROOT=os.path.dirname(os.path.abspath(__file__))
tag, sc, A, T = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
draws=list(map(int,open(f'{ROOT}/scenes/{sc}/meta.txt').read().split())); B=draws[draws.index(A)+1]
r=lambda i: cv2.imread(f'{ROOT}/scenes/{sc}/truth_{i:04d}.png')
o=cv2.imread(f'{ROOT}/out/{tag}/{sc}/{A}_{T}.png')
lab=lambda im,s: cv2.putText(im.copy(),s,(10,30),cv2.FONT_HERSHEY_SIMPLEX,1,(0,0,255),2)
top=np.hstack([lab(r(A),'A'),lab(r(B),'B')]); bot=np.hstack([lab(r(T),'truth'),lab(o,'interp')])
cv2.imwrite(sys.argv[5] if len(sys.argv)>5 else 'sheet.jpg', cv2.resize(np.vstack([top,bot]),None,fx=0.75,fy=0.75))
