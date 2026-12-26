"""Use a private directory outside the application."""
import os,shutil,subprocess,sys,pathlib,datetime
os.umask(0o077)
root=pathlib.Path(__file__).resolve().parents[1]
target=pathlib.Path(sys.argv[1]).expanduser().resolve()
if target.is_relative_to(root):raise SystemExit('Choose an external directory')
target.mkdir(parents=True,exist_ok=True)
prefix=target/datetime.datetime.now().strftime('okima-%Y%m%d-%H%M%S')
subprocess.run([shutil.which('node'),'tools/deploy-config.mjs','--require'],cwd=root,check=True)
subprocess.run([shutil.which('npx'),'wrangler','d1','export','okima','--remote','--config','wrangler.deploy.jsonc','--output',str(prefix)+'.sql'],cwd=root,check=True)
shutil.copyfile(root/'wrangler.deploy.jsonc',str(prefix)+'.jsonc')
