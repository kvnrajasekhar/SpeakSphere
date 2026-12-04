import tarfile
from types import SimpleNamespace
from scripts import prepare_staging_source as source


def test_snapshot_is_reproducible_and_excludes_secrets_and_frontend(tmp_path,monkeypatch):
    for name in ('app/main.py','app/.env','app/private.key','dashboard/src.ts','config.py'):
        path=tmp_path/name
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_text('example')
    monkeypatch.setattr(source.subprocess,'run',lambda *a,**kw:SimpleNamespace(
        stdout='app/main.py\0app/.env\0app/private.key\0dashboard/src.ts\0config.py\0'))
    first=source.prepare(tmp_path,tmp_path/'release')
    second=source.prepare(tmp_path,tmp_path/'release')
    assert first==second
    with tarfile.open(first['archive']) as tar:
        assert set(tar.getnames())=={'app/main.py','config.py','SOURCE_MANIFEST.json'}
