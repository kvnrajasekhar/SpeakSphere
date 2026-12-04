"""Read-only GCP preflight. Lists metadata; never reads secret values or provisions resources."""
import argparse
import json
import shutil
import subprocess


def inspect(project, region):
    if not shutil.which('gcloud'):
        return {'status':'BLOCKED','reason':'GCLOUD_UNAVAILABLE'}
    checks = {}
    services = subprocess.run(['gcloud','services','list','--enabled','--project',project,'--format=json','--quiet'],
                              capture_output=True,text=True,timeout=30)
    if services.returncode:
        return {'status':'BLOCKED','reason':'SERVICE_METADATA_UNAVAILABLE','created_resources':False}
    enabled = {row['config']['name'] for row in json.loads(services.stdout)}
    required_apis = dict(cloud_sql='sqladmin.googleapis.com',cloud_run='run.googleapis.com',
        firestore='firestore.googleapis.com',secrets='secretmanager.googleapis.com',
        service_accounts='iam.googleapis.com',image_repositories='artifactregistry.googleapis.com')
    commands = {
        'cloud_sql':['sql','instances','list'],
        'cloud_run':['run','services','list','--region',region],
        'firestore':['firestore','databases','list'],
        'secrets':['secrets','list'],
        'service_accounts':['iam','service-accounts','list'],
        'image_repositories':['artifacts','repositories','list','--location',region],
    }
    for name, args in commands.items():
        if required_apis[name] not in enabled:
            checks[name]={'accessible':False,'reason':'API_DISABLED'}
            continue
        result = subprocess.run(['gcloud',*args,'--project',project,'--format=json','--quiet'],
                                capture_output=True,text=True,timeout=30)
        if result.returncode:
            checks[name]={'accessible':False}
        else:
            rows=json.loads(result.stdout)
            checks[name]={'accessible':True,'count':len(rows),
                          'names':[row.get('name',row.get('metadata',{}).get('name')) for row in rows]}
    return {'status':'INSPECTED','project':project,'region':region,'resources':checks,
            'created_resources':False}


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--project',required=True)
    parser.add_argument('--region',default='asia-south1')
    args=parser.parse_args()
    print(json.dumps(inspect(args.project,args.region),indent=2))
