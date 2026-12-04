from types import SimpleNamespace
import json
from scripts import check_gcp_readiness as probe


def test_preflight_only_lists_metadata(monkeypatch):
    commands=[]
    monkeypatch.setattr(probe.shutil,'which',lambda name:'gcloud')
    def run(args,**kwargs):
        commands.append(args)
        assert 'list' in args and '--project' in args and '--quiet' in args
        assert not {'create','deploy','access','enable','add-iam-policy-binding'} & set(args)
        rows = [{'config':{'name':api}} for api in ('sqladmin.googleapis.com','run.googleapis.com',
            'firestore.googleapis.com','secretmanager.googleapis.com','iam.googleapis.com','artifactregistry.googleapis.com')]
        return SimpleNamespace(returncode=0,stdout=json.dumps(rows) if args[1]=='services' else '[]')
    monkeypatch.setattr(probe.subprocess,'run',run)
    result=probe.inspect('speaksphere-dev','asia-south1')
    assert result['created_resources'] is False and len(commands)==7
    assert all(r['count']==0 for r in result['resources'].values())
