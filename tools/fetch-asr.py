#!/usr/bin/env python3
"""Build-time only: fetch pinned redistributable speech assets, verify SHA-256,
then split the large model into cacheable same-origin pieces. No runtime API."""
import argparse, hashlib, pathlib, subprocess, tarfile, shutil, tempfile
ROOT=pathlib.Path(__file__).resolve().parents[1]
REV='f19f6cc687410b5e9e5bb5953f8415feda43fc51'
BASE=f'https://huggingface.co/Altushkins/GigaAM-v4-onnx/resolve/{REV}/gigaam-v4-ru'
SOURCES={
 'sherpa-web.tgz':('https://pub.dev/api/archives/sherpa_onnx_web-2.0.4.tar.gz','428dfe500214efcdbac22cb449f1e77f52bd0907bedecba91fc2cb1a7a4196c5'),
 'zipformer.tar.bz2':('https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-small-zipformer-ru-2024-09-18.tar.bz2','f766cea7df7e7204a5eac9edfba2d05e7546523a88e803f4a110b1865358d51a'),
 'gigaam/model.int8.onnx':(BASE+'/model.int8.onnx?download=true','d7a9a9a270802d340627375529a63cc9acb22d188736031b1090a596534aa096'),
 'gigaam/tokens.txt':(BASE+'/tokens.txt','4d2eff5a043cc91a9b42a58640acffd9081465067c300250dd261828b0cb6e86'),
}
def sha(path):
 h=hashlib.sha256()
 with path.open('rb') as f:
  for data in iter(lambda:f.read(1024*1024),b''):h.update(data)
 return h.hexdigest()
def source(cache,name):
 url,expected=SOURCES[name];path=cache/name
 if path.exists() and sha(path)==expected:return path
 path.parent.mkdir(parents=True,exist_ok=True)
 temp=path.with_suffix(path.suffix+'.download')
 subprocess.run(['curl','-fLsS','--retry','2','--max-time','600',url,'-o',str(temp)],check=True)
 if sha(temp)!=expected:raise RuntimeError('Checksum mismatch: '+name)
 temp.replace(path)
 return path
def extract(archive,member,out):
 out.parent.mkdir(parents=True,exist_ok=True)
 with archive.extractfile(member) as inp, out.open('wb') as f:shutil.copyfileobj(inp,f)
def main():
 ap=argparse.ArgumentParser();ap.add_argument('--cache',type=pathlib.Path,default=ROOT/'.asr-downloads');args=ap.parse_args()
 target=ROOT/'asr'/'assets';target.mkdir(parents=True,exist_ok=True)
 with tarfile.open(source(args.cache,'sherpa-web.tgz')) as arc:
  for f in ['sherpa-onnx-wasm-web.wasm','sherpa-onnx-wasm-web.js','sherpa-onnx-asr.js']:
   extract(arc,'assets/'+f,target/'sherpa'/f)
  extract(arc,'LICENSE',target/'sherpa'/'LICENSE')
 with tarfile.open(source(args.cache,'zipformer.tar.bz2')) as arc:
  prefix='sherpa-onnx-small-zipformer-ru-2024-09-18/'
  for f in ['encoder.int8.onnx','decoder.onnx','joiner.int8.onnx','tokens.txt']:
   extract(arc,prefix+f,target/'zipformer'/f)
 dest=target/'gigaam';dest.mkdir(exist_ok=True)
 with source(args.cache,'gigaam/model.int8.onnx').open('rb') as f:
  for index in range(4):
   part=f.read(64*1024*1024)
   (dest/f'model.part{index}').write_bytes(part)
  if f.read(1):raise RuntimeError('Unexpected model size')
 shutil.copyfile(source(args.cache,'gigaam/tokens.txt'),dest/'tokens.txt')
 print('Verified local ASR artifacts:',sum(f.stat().st_size for f in target.rglob('*') if f.is_file()),'bytes')
if __name__=='__main__':main()
