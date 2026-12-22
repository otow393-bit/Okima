"""Post-deployment smoke checks without user credentials."""
import urllib.request,urllib.error,sys,json
origin=sys.argv[1].rstrip('/')
for path,expected in [('/',200),('/browse',200),('/admin',200),('/api/me',200),('/api/list',401),('/api/admin/users',403),('/api/ticket',401),('/api/play/invalid/main',401),('/manifest.webmanifest',200)]:
 try:r=urllib.request.urlopen(origin+path,timeout=15)
 except urllib.error.HTTPError as e:r=e
 if r.status!=expected:raise SystemExit(f'{path} returned {r.status}, expected {expected}')
 if path=='/api/me':assert not json.load(r).get('email')
 if path in ['/','/admin','/browse']:assert b'<div id="root">' in r.read()
 print('PASS',path)
