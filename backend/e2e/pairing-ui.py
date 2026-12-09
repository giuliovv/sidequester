"""Browser regression for pairing hydration; called by pairing-ui.mjs."""
import json
import sys
from playwright.sync_api import sync_playwright

config = json.load(sys.stdin)
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=config['chromium'])
    contexts = []
    pages = []
    errors = []
    console_errors = []
    try:
        for index, token in enumerate(config['tokens']):
            context = browser.new_context(viewport={'width': 390 if index == 0 else 1280, 'height': 844})
            contexts.append(context)
            page = context.new_page()
            pages.append(page)
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.on('console', lambda message: console_errors.append(message.text) if message.type == 'error' else None)
            # Push has its own API E2E suite. This test exercises real Firestore listeners and writes.
            page.route('**/api/notify', lambda route: route.fulfill(json={'data': {'sent': 0}}))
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
        sender, recipient = pages
        sender.get_by_role('button', name='NEW MISSION FOR UI', exact=True).click()
        sender.locator('#mission-title').fill('Browser delivery regression')
        sender.get_by_role('button', name='SEND TO UI', exact=True).click()
        recipient.get_by_role('button').filter(has_text='Browser delivery regression').wait_for(timeout=15000)
        print('PASS title-only mission appears live for recipient')
        recipient.get_by_role('button').filter(has_text='Browser delivery regression').click()
        recipient.get_by_role('button', name='START MISSION', exact=True).click()
        sender.locator('.mission-row').filter(has_text='Browser delivery regression').get_by_text('In progress', exact=True).wait_for(timeout=15000)
        print('PASS sender sees recipient start without refreshing')
        recipient.get_by_role('button', name='MARK AS DONE', exact=True).click()
        recipient.get_by_role('heading', name='MISSION COMPLETE', exact=True).wait_for(timeout=15000)
        sender.locator('.completed summary').click()
        sender.locator('.completed .mission-row').filter(has_text='Browser delivery regression').get_by_text('Done', exact=True).wait_for(timeout=15000)
        print('PASS completion reaches sender without refreshing')
        assert not errors, errors
        assert not console_errors, console_errors
        print('PASS no browser JavaScript errors')
    except Exception:
        print('Browser console errors:', console_errors)
        raise
    finally:
        for page in pages:
            page.unroute_all(behavior='ignoreErrors')
        for context in contexts:
            context.close()
        browser.close()
