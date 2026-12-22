"""Batch conversion for an existing local season folder. Existing outputs are skipped."""
from prepare import prepare
import pathlib,re,sys
source,target=map(pathlib.Path,sys.argv[1:3])
for src in sorted(source.iterdir()):
 m=re.search(r'S(\d{1,3})E(\d{1,4})',src.name,re.I)
 if not m or src.suffix.lower() not in ['.mkv','.mp4','.mov','.avi','.m2ts','.webm']:continue
 key=f'S{int(m[1]):02}E{int(m[2]):02}'
 out=target/key
 if out.exists():print('Skipped existing',out);continue
 prepare(src,out,key)
