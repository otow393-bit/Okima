"""Offline preparation. Creates a new folder and leaves the source unchanged."""
import argparse,subprocess,json,pathlib,re
def prepare(src,out,key):
 if not re.fullmatch(r'S\d{2,3}E\d{2,4}',key):raise ValueError('Expected S01E01')
 if not src.is_file():raise ValueError('Select one video file')
 data=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(src.resolve())]))
 video=next(x for x in data['streams'] if x['codec_type']=='video')
 audio=[x for x in data['streams'] if x['codec_type']=='audio']
 out.mkdir(parents=True,exist_ok=False)
 heights=sorted({min(video['height']//2*2,h) for h in [480,720,1080]})
 desc=f"{video['codec_name']} {video['width']}x{video['height']} | "+', '.join(a['codec_name']+' '+a.get('tags',{}).get('language','und') for a in audio)
 manifest=['#EXTM3U','#EXT-X-VERSION:3']
 def encode(name,flags):
  subprocess.run(['ffmpeg','-v','error','-nostdin','-i',str(src.resolve()),*flags,'-f','hls','-hls_time','6','-hls_playlist_type','vod','-hls_segment_filename',name+'_%06d.ts',name+'.m3u8'],cwd=out,check=True)
 for i,a in enumerate(audio):
  name=f'{key}_variant_audio{i}'
  language=re.sub('[^a-zA-Z-]','',a.get('tags',{}).get('language','und'))
  language={'jpn':'ja','eng':'en','fas':'fa','per':'fa','ara':'ar'}.get(language,language)
  encode(name,['-map',f'0:a:{i}','-vn','-c:a','aac','-ac','2','-b:a','160k'])
  manifest.append(f'#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="{language} {i+1}",LANGUAGE="{language}",DEFAULT={"YES" if not i else "NO"},AUTOSELECT=YES,URI="{name}.m3u8"')
 for index,sub in enumerate(x for x in data['streams'] if x['codec_type']=='subtitle'):
  if sub['codec_name'] not in ['ass','ssa','subrip','webvtt','mov_text']:continue
  lang=re.sub('[^a-zA-Z-]','',sub.get('tags',{}).get('language','und'))
  subprocess.run(['ffmpeg','-v','error','-nostdin','-i',str(src.resolve()),'-map',f'0:s:{index}','-c:s','webvtt',str(out/f'{key}.{lang}.{index}.vtt')],check=True)
 for h in heights:
  name=f'{key}_variant{h}'
  br=1200 if h<=480 else 2800 if h<=720 else 5500
  width=round(video['width']*h/video['height']/2)*2
  encode(name,['-map','0:v:0','-an','-vf',f'scale={width}:{h}','-pix_fmt','yuv420p','-c:v','libx264','-preset','fast','-b:v',f'{br}k','-maxrate',f'{br}k','-bufsize',f'{2*br}k','-sc_threshold','0','-force_key_frames','expr:gte(t,n_forced*6)'])
  manifest.extend([f'#EXT-X-STREAM-INF:BANDWIDTH={(br+240)*1000},RESOLUTION={width}x{h}'+(',AUDIO="audio"' if audio else ''),name+'.m3u8'])
 (out/(key+'.m3u8')).write_text('\n'.join(manifest)+'\n')
 (out/(key+'.okima.json')).write_text(json.dumps({'descr':desc,'version':'HLS '+' '.join(str(h)+'p' for h in heights)+' '+' '.join(a.get('tags',{}).get('language','und') for a in audio)}))
 print(desc)
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('src',type=pathlib.Path);p.add_argument('out',type=pathlib.Path);p.add_argument('episode')
 args=p.parse_args();prepare(args.src,args.out,args.episode)
