"""Build a reproducible backend source snapshot without committing or including credentials."""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tarfile

DIRECTORIES = {'app','agent_orchestrator','inventory','parties','pdf_service','models','webhook_service','scripts'}
FILES = {'config.py','requirements.txt','Dockerfile.backend','cloudbuild.backend.yaml','.dockerignore'}


def prepare(root, output):
    root = Path(root).resolve()
    paths = subprocess.run(['git','ls-files','-z','--cached','--others','--exclude-standard'],
                           cwd=root,check=True,capture_output=True,text=True,encoding='utf-8').stdout.split('\0')
    content = {}
    for name in sorted(set(paths)):
        relative = Path(name)
        if not name or (relative.parts[0] not in DIRECTORIES and name not in FILES):
            continue
        if any(part in ('__pycache__','.venv','node_modules') for part in relative.parts):
            continue
        if relative.name.startswith('.env') or relative.suffix.lower() in ('.pem','.key','.pyc') or relative.name in ('credentials.json','service_account.json'):
            continue
        path = root / relative
        if path.is_symlink() or not path.resolve().is_relative_to(root):
            raise ValueError('Release files must remain inside the source directory')
        if path.is_file():
            content[relative.as_posix()] = path.read_bytes()
    manifest = {name:hashlib.sha256(data).hexdigest() for name,data in content.items()}
    source_digest = hashlib.sha256(json.dumps(manifest,sort_keys=True).encode()).hexdigest()
    content['SOURCE_MANIFEST.json'] = json.dumps({'source_sha256':source_digest,'files':manifest},sort_keys=True).encode()
    output = Path(output)
    output.mkdir(parents=True,exist_ok=True)
    archive = output / f'speaksphere-{source_digest[:16]}.tar.gz'
    with archive.open('wb') as raw, gzip.GzipFile(fileobj=raw,mode='wb',mtime=0,filename='') as compressed:
        with tarfile.open(fileobj=compressed,mode='w') as tar:
            for name,data in sorted(content.items()):
                info = tarfile.TarInfo(name)
                info.size,info.mtime,info.mode = len(data),0,0o644
                tar.addfile(info,io.BytesIO(data))
    return {'archive':str(archive.resolve()),'source_sha256':source_digest,
            'archive_sha256':hashlib.sha256(archive.read_bytes()).hexdigest(),'files':len(manifest)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--output',default='output/staging')
    args = parser.parse_args()
    print(json.dumps(prepare(Path(__file__).resolve().parents[1],args.output),indent=2))
