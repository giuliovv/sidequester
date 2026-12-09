"""Enable guest Auth and publish this repository's Firestore rules using Google ADC."""
from pathlib import Path
import google.auth
from google.auth.transport.requests import AuthorizedSession

PROJECT = 'sidequester-e6740'
credentials, _ = google.auth.default(scopes=['https://www.googleapis.com/auth/cloud-platform'])
session = AuthorizedSession(credentials)
response = session.patch(
    f'https://identitytoolkit.googleapis.com/admin/v2/projects/{PROJECT}/config',
    params={'updateMask': 'signIn.anonymous.enabled'},
    json={'signIn': {'anonymous': {'enabled': True}}}, timeout=30)
response.raise_for_status()
print('Anonymous authentication enabled')
response = session.post(
    f'https://firebaserules.googleapis.com/v1/projects/{PROJECT}/rulesets',
    json={'source': {'files': [{'name': 'firestore.rules', 'content':
        (Path(__file__).resolve().parents[2] / 'firestore.rules').read_text()}]}}, timeout=30)
response.raise_for_status()
ruleset = response.json()['name']
response = session.patch(
    f'https://firebaserules.googleapis.com/v1/projects/{PROJECT}/releases/cloud.firestore',
    json={'release': {'name': f'projects/{PROJECT}/releases/cloud.firestore', 'rulesetName': ruleset},
          'updateMask': 'rulesetName'}, timeout=30)
response.raise_for_status()
print('Firestore rules published:', ruleset)
