"""Local one-time consent, passes secrets to Wrangler via stdin only."""
from http.server import BaseHTTPRequestHandler,HTTPServer
from urllib.parse import urlencode,urlparse,parse_qs
from urllib.request import urlopen
import secrets,subprocess,json,getpass,webbrowser,shutil,os
client=input('Google web client ID: ').strip()
secret=getpass.getpass('Google web client secret: ').strip()
redirect='http://127.0.0.1:8765/'
state=secrets.token_urlsafe(32)
import sys
scope='https://www.googleapis.com/auth/drive.readonly'
if '--manage-drive' in sys.argv:
 if input('Grant full Google Drive access for file management? Type MANAGE: ')!='MANAGE':raise SystemExit('Cancelled')
 scope='https://www.googleapis.com/auth/drive'
params=dict(client_id=client,redirect_uri=redirect,response_type='code',scope=scope,state=state,prompt='consent',access_type='offline')
class Handler(BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def do_GET(self):
  data=parse_qs(urlparse(self.path).query)
  if data.get('state')!=[state] or not data.get('code'):
   self.send_error(400);return
  self.server.code=data['code'][0]
  self.send_response(200);self.end_headers();self.wfile.write(b'Close this tab and return to the terminal.')
with HTTPServer(('127.0.0.1',8765),Handler) as srv:
 srv.timeout=240
 url='https://accounts.google.com/o/oauth2/v2/auth?'+urlencode(params)
 if not webbrowser.open(url):print(url)
 srv.handle_request()
 if not hasattr(srv,'code'):raise SystemExit('No valid consent. Try again.')
 token=json.load(urlopen('https://oauth2.googleapis.com/token',urlencode(dict(client_id=client,client_secret=secret,code=srv.code,redirect_uri=redirect,grant_type='authorization_code')).encode(),timeout=30))
if not token.get('refresh_token'):raise SystemExit('No refresh token')
if input('Update GOOGLE_ID, GOOGLE_SECRET and DRIVE_REFRESH for the configured Worker? Type YES: ')=='YES':
 for k,v in dict(GOOGLE_ID=client,GOOGLE_SECRET=secret,DRIVE_REFRESH=token['refresh_token']).items():
  subprocess.run([shutil.which('npx'),'wrangler','secret','put',k],input=v.encode(),check=True)
