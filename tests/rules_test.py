"""Run against the Firebase Rules test API with GOOGLE_APPLICATION_CREDENTIALS set.

The test API evaluates the inline ruleset without publishing it or changing data.
"""

from pathlib import Path

import google.auth
from google.auth.transport.requests import Request
import requests

PROJECT = 'sidequester-e6740'
ROOT = Path(__file__).resolve().parents[1]
PAIR = '/databases/(default)/documents/pairs/pair-a'
MISSION = '/databases/(default)/documents/missions/mission-a'


def test_case(name, uid, method, path, expected, resource=None, data=None, mocks=None, provider='google.com'):
    request = {'path': path, 'method': method, 'auth': {'uid': uid, 'token': {'firebase': {'sign_in_provider': provider}}}}
    if data is not None:
        request['resource'] = {'data': data}
    case = {'expectation': expected, 'request': request}
    if resource is not None:
        case['resource'] = {'data': resource}
    if mocks:
        case['functionMocks'] = mocks
    return name, case


def pair_mocks(members, status='active'):
    return [
        {'function': 'exists', 'args': [{'exactValue': PAIR}], 'result': {'value': True}},
        {'function': 'get', 'args': [{'exactValue': PAIR}],
         'result': {'value': {'data': {'members': members, 'status': status}}}},
    ]


def main():
    mission = {
        'pairId': 'pair-a', 'fromUid': 'alice', 'toUid': 'bob',
        'title': 'Pick up oat milk', 'status': 'sent',
        'createdAt': '2026-12-09T16:00:00Z',
    }
    cases = [
        test_case('self profile read', 'alice', 'get', '/databases/(default)/documents/users/alice', 'ALLOW',
                  resource={'displayName': 'Alice', 'pairId': 'pair-a'}),
        test_case('other profile denied', 'eve', 'get', '/databases/(default)/documents/users/alice', 'DENY',
                  resource={'displayName': 'Alice', 'pairId': 'pair-a'}),
        test_case('member mission read', 'bob', 'get', MISSION, 'ALLOW', resource=mission,
                  mocks=pair_mocks(['alice', 'bob'])),
        test_case('cross-pair mission read denied', 'eve', 'get', MISSION, 'DENY', resource=mission,
                  mocks=pair_mocks(['alice', 'bob'])),
        test_case('sender creates paired mission', 'alice', 'create', MISSION, 'ALLOW', data=mission,
                  mocks=pair_mocks(['alice', 'bob'])),
        test_case('outsider cannot create paired mission', 'eve', 'create', MISSION, 'DENY', data=mission,
                  mocks=pair_mocks(['alice', 'bob'])),
        test_case('recipient cannot create as sender', 'bob', 'create', MISSION, 'DENY', data=mission,
                  mocks=pair_mocks(['alice', 'bob'])),
        test_case('recipient starts mission', 'bob', 'update', MISSION, 'ALLOW', resource=mission,
                  data={**mission, 'status': 'started', 'startedAt': '2026-12-09T16:01:00Z'},
                  mocks=pair_mocks(['alice', 'bob'])),
        test_case('guest member reads mission', 'bob', 'get', MISSION, 'ALLOW', resource=mission,
                  mocks=pair_mocks(['alice', 'bob']), provider='anonymous'),
        test_case('guest cannot send mission', 'alice', 'create', MISSION, 'DENY', data=mission,
                  mocks=pair_mocks(['alice', 'bob']), provider='anonymous'),
        test_case('guest can start received mission', 'bob', 'update', MISSION, 'ALLOW', resource=mission,
                  data={**mission, 'status': 'started', 'startedAt': '2026-12-09T16:01:00Z'},
                  mocks=pair_mocks(['alice', 'bob']), provider='anonymous'),
        test_case('guest can finish received mission', 'bob', 'update', MISSION, 'ALLOW',
                  resource={**mission, 'status': 'started', 'startedAt': '2026-12-09T16:01:00Z'},
                  data={**mission, 'status': 'done', 'startedAt': '2026-12-09T16:01:00Z',
                        'doneAt': '2026-12-09T16:02:00Z'},
                  mocks=pair_mocks(['alice', 'bob']), provider='anonymous'),
        test_case('sender cannot start mission', 'alice', 'update', MISSION, 'DENY', resource=mission,
                  data={**mission, 'status': 'started', 'startedAt': '2026-12-09T16:01:00Z'},
                  mocks=pair_mocks(['alice', 'bob'])),
        test_case('outsider cannot start mission', 'eve', 'update', MISSION, 'DENY', resource=mission,
                  data={**mission, 'status': 'started', 'startedAt': '2026-12-09T16:01:00Z'},
                  mocks=pair_mocks(['alice', 'bob'])),
        test_case('ended pair cannot create', 'alice', 'create', MISSION, 'DENY', data=mission,
                  mocks=pair_mocks(['alice', 'bob'], 'ended')),
        test_case('ended pair cannot start', 'bob', 'update', MISSION, 'DENY', resource=mission,
                  data={**mission, 'status': 'started', 'startedAt': '2026-12-09T16:01:00Z'},
                  mocks=pair_mocks(['alice', 'bob'], 'ended')),
        test_case('recipient can reply after completion', 'bob', 'update', MISSION, 'ALLOW',
                  resource={**mission, 'status': 'done', 'startedAt': '2026-12-09T16:01:00Z',
                            'doneAt': '2026-12-09T16:02:00Z'},
                  data={**mission, 'status': 'done', 'startedAt': '2026-12-09T16:01:00Z',
                        'doneAt': '2026-12-09T16:02:00Z', 'reply': 'All done'},
                  mocks=pair_mocks(['alice', 'bob'])),
        test_case('sender cannot forge completion reply', 'alice', 'update', MISSION, 'DENY',
                  resource={**mission, 'status': 'done', 'startedAt': '2026-12-09T16:01:00Z',
                            'doneAt': '2026-12-09T16:02:00Z'},
                  data={**mission, 'status': 'done', 'startedAt': '2026-12-09T16:01:00Z',
                        'doneAt': '2026-12-09T16:02:00Z', 'reply': 'All done'},
                  mocks=pair_mocks(['alice', 'bob'])),
        test_case('invite client read denied', 'alice', 'get', '/databases/(default)/documents/invites/code', 'DENY',
                  resource={'code': 'code'}),
    ]
    credentials, _ = google.auth.default(scopes=['https://www.googleapis.com/auth/cloud-platform'])
    credentials.refresh(Request())
    response = requests.post(
        f'https://firebaserules.googleapis.com/v1/projects/{PROJECT}:test',
        headers={'Authorization': f'Bearer {credentials.token}'},
        json={'source': {'files': [{'name': 'firestore.rules', 'content': (ROOT / 'firestore.rules').read_text()}]},
              'testSuite': {'testCases': [case for _, case in cases]}},
        timeout=30,
    )
    response.raise_for_status()
    result = response.json()
    errors = [issue for issue in result.get('issues', []) if issue.get('severity') == 'ERROR']
    if errors:
        raise AssertionError(errors)
    for (name, _), state in zip(cases, result.get('testResults', [])):
        print(f'{name}: {state.get("state")}')
        if state.get('state') != 'SUCCESS':
            raise AssertionError(f'{name}: {state}')
    if len(result.get('testResults', [])) != len(cases):
        raise AssertionError('Missing test results')


if __name__ == '__main__':
    main()
