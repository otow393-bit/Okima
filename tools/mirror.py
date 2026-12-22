"""Call only after upload is complete. Pass the root or top-level show ID."""
import os,sys,urllib.request,json,urllib.parse
origin=os.environ['OKIMA_ORIGIN'].rstrip('/')
if urllib.parse.urlsplit(origin).scheme!='https':raise SystemExit('HTTPS only')
req=urllib.request.Request(origin+'/api/mirror',json.dumps({'folder':sys.argv[1]}).encode(),headers={'Content-Type':'application/json','Origin':origin,'Authorization':'Bearer '+os.environ['MIRROR_SECRET']})
print(urllib.request.urlopen(req,timeout=30).read().decode())
