"""Browser regression for pairing hydration; called by pairing-ui.mjs."""
import json
import sys
from playwright.sync_api import sync_playwright

config = json.load(sys.stdin)
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=config['chromium'])
    contexts = []
    errors = []
    try:
        for index, token in enumerate(config['tokens']):
            context = browser.new_context(viewport={'width': 390 if index == 0 else 1280, 'height': 844})
            contexts.append(context)
            page = context.new_page()
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(config['url'], wait_until='domcontentloaded')
            page.evaluate('''async token => {
              const {auth} = await import('/src/firebase.ts');
              const {signInWithCustomToken} = await import('/node_modules/.vite/deps/firebase_auth.js');
              await signInWithCustomToken(auth, token);
            }''', token)
            page.get_by_role('heading', name='MISSIONS', exact=True).wait_for(timeout=30000)
            assert page.get_by_role('button', name='Create invite', exact=True).count() == 0
            page.reload(wait_until='domcontentloaded')
            page.get_by_role('heading', name='MISSIONS', exact=True).wait_for(timeout=30000)
            assert page.get_by_role('button', name='Create invite', exact=True).count() == 0
            print(f'PASS paired account {index + 1}: login and reload show missions')
        assert not errors, errors
        print('PASS no browser JavaScript errors')
    finally:
        for context in contexts:
            context.close()
        browser.close()
