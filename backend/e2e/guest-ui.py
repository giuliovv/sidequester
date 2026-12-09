"""No-login invite and recipient actions against the real Firebase rules."""
import json
import sys
import requests
from playwright.sync_api import sync_playwright

config = json.load(sys.stdin)
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=config['chromium'])
    contexts = [browser.new_context(viewport={'width': 390, 'height': 844}) for _ in range(3)]
    errors = []
    try:
        sender, guest, outsider = [context.new_page() for context in contexts]
        for page in [sender, guest]:
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.on('console', lambda msg: errors.append(msg.text) if msg.type == 'error' else None)
        sender.goto(config['url'], wait_until='domcontentloaded')
        sender.evaluate('''async token => {
          const {auth} = await import('/src/firebase.ts');
          const {signInWithCustomToken} = await import('/node_modules/.vite/deps/firebase_auth.js');
          await signInWithCustomToken(auth, token);
        }''', config['token'])
        sender.locator('#invitee-name').fill('Guest Person')
        sender.get_by_role('button', name='Create invite', exact=True).click()
        invite = sender.locator('.invitation strong').inner_text(timeout=30000)
        guest.goto(invite, wait_until='domcontentloaded')
        guest.get_by_role('heading', name='MISSIONS', exact=True).wait_for(timeout=30000)
        assert guest.evaluate("(async () => (await import('/src/firebase.ts')).auth.currentUser.isAnonymous)()")
        guest.get_by_role('button', name='CONNECT GOOGLE TO SEND TO SENDER', exact=True).wait_for()
        print('PASS invite joins guest automatically without Google login', flush=True)
        guest.reload(wait_until='domcontentloaded')
        guest.get_by_role('heading', name='MISSIONS', exact=True).wait_for(timeout=30000)
        print('PASS guest access survives reload', flush=True)
        outsider.goto(invite, wait_until='domcontentloaded')
        outsider.get_by_role('heading', name='THIS INVITE IS ACCEPTED.', exact=True).wait_for(timeout=30000)
        print('PASS used invite cannot grant access to another browser', flush=True)
        sender.get_by_role('button', name='NEW MISSION FOR GUEST', exact=True).click()
        sender.locator('#mission-title').fill('Guest delivery test')
        sender.get_by_role('button', name='SEND TO GUEST', exact=True).click()
        guest.locator('.mission-row').filter(has_text='Guest delivery test').wait_for(timeout=15000)
        print('PASS mission arrives live for guest', flush=True)
        session = guest.evaluate("(async () => { const {auth} = await import('/src/firebase.ts'); return {uid: auth.currentUser.uid, token: await auth.currentUser.getIdToken()}; })()")
        headers = {'Authorization': 'Bearer ' + session['token']}
        root = 'https://firestore.googleapis.com/v1/projects/sidequester-e6740/databases/(default)/documents'
        user_doc = requests.get(root + '/users/' + session['uid'], headers=headers, timeout=20).json()
        pair_id = user_doc['fields']['pairId']['stringValue']
        pair_doc = requests.get(root + '/pairs/' + pair_id, headers=headers, timeout=20).json()
        partner = next(item['stringValue'] for item in pair_doc['fields']['members']['arrayValue']['values'] if item['stringValue'] != session['uid'])
        denied_invite = requests.post('http://localhost:5185/api/createInvite', headers=headers, json={'inviteeLabel': 'X', 'displayName': 'Guest'}, timeout=20)
        denied_send = requests.post(root + '/missions', headers=headers, json={'fields': {
            'pairId': {'stringValue': pair_id}, 'fromUid': {'stringValue': session['uid']},
            'toUid': {'stringValue': partner}, 'title': {'stringValue': 'Must be denied'},
            'status': {'stringValue': 'sent'}, 'createdAt': {'timestampValue': '2026-12-09T20:00:00Z'}}}, timeout=20)
        assert denied_invite.status_code == 412 and denied_send.status_code == 403
        print('PASS API and Firestore deny guest sending', flush=True)
        guest.locator('.mission-row').filter(has_text='Guest delivery test').click()
        guest.get_by_role('button', name='START MISSION', exact=True).click()
        sender.locator('.mission-row').filter(has_text='Guest delivery test').get_by_text('In progress', exact=True).wait_for(timeout=15000)
        guest.get_by_role('button', name='MARK AS DONE', exact=True).click()
        guest.get_by_role('heading', name='MISSION COMPLETE', exact=True).wait_for(timeout=15000)
        sender.locator('.completed summary').click()
        sender.locator('.completed .mission-row').filter(has_text='Guest delivery test').get_by_text('Done', exact=True).wait_for(timeout=15000)
        print('PASS guest starts and completes, sender sees both updates', flush=True)
        assert not errors, errors
    finally:
        for context in contexts:
            context.close()
        browser.close()
