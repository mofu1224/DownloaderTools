import socket
import sys
import threading
import time
from contextlib import contextmanager

from playwright.sync_api import sync_playwright


@contextmanager
def serve(tmp_path):
    import uvicorn

    from downloader_tools.web import create_app

    listener = None
    for port in range(8765, 8785):
        candidate = socket.socket()
        try:
            candidate.bind(("127.0.0.1", port))
            candidate.listen()
            listener = candidate
            break
        except OSError:
            candidate.close()
    assert listener
    app = create_app(tmp_path, bootstrap_token="browser-fixture", start_scheduler=False)
    server = uvicorn.Server(uvicorn.Config(app, log_level="error", access_log=False))
    worker = threading.Thread(target=lambda: server.run(sockets=[listener]), daemon=True)
    worker.start()
    for _ in range(100):
        if server.started:
            break
        time.sleep(0.05)
    assert server.started
    try:
        yield port
    finally:
        server.should_exit = True
        worker.join(10)
        listener.close()
        assert not worker.is_alive()


def test_browser_create_pause_history_settings_and_mobile(tmp_path):
    from downloader_tools.paths import root_path

    errors = []
    with serve(tmp_path) as port:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                channel="msedge" if sys.platform == "win32" else None, headless=True
            )
            page = browser.new_page(viewport={"width": 1440, "height": 1100})
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(f"http://127.0.0.1:{port}/#token=browser-fixture")
            page.get_by_text("接続済み", exact=True).wait_for()
            page.get_by_label("URL", exact=False).fill("https://example.com/video?signature=secret")
            theme = page.get_by_role("button", name="ダークモード", exact=True)
            previous = theme.get_attribute("aria-pressed")
            theme.focus()
            page.keyboard.press("Space")
            selected = theme.get_attribute("aria-pressed")
            assert selected != previous
            assert page.locator("#urls").input_value().endswith("signature=secret")
            page.get_by_role("button", name="＋ キューに追加").click()
            page.locator(".source-card").wait_for()
            assert "signature=secret" not in page.locator("#queue-list").inner_text()
            page.get_by_role("button", name="一時停止", exact=True).click()
            page.get_by_text("一時停止", exact=True).wait_for()
            from playwright.sync_api import expect

            source_id = page.locator(".source-card").get_attribute("data-id")
            log = tmp_path / "data/logs" / (source_id + ".log")
            log.parent.mkdir(parents=True, exist_ok=True)
            log.write_text("取得開始\n", encoding="utf-8")
            page.get_by_role("button", name="詳細", exact=True).click()
            expect(page.locator("#detail-log")).to_contain_text("取得開始")
            with log.open("a", encoding="utf-8") as stream:
                stream.write("転送中 12345 bytes\n")
            expect(page.locator("#detail-log")).to_contain_text("転送中 12345 bytes")
            page.get_by_role("button", name="詳細を閉じる", exact=True).click()
            screenshots = root_path() / ".cache/screenshots"
            screenshots.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(screenshots / "desktop.png"), full_page=True)
            page.get_by_role("button", name="履歴", exact=False).click()
            page.locator("#history-list .source-card").wait_for()
            page.get_by_role("button", name="設定", exact=False).click()
            page.get_by_label("全体の並列数").fill("3")
            page.get_by_role("button", name="設定を保存").click()
            page.get_by_text("実行予算を保存しました。", exact=True).wait_for()
            page.get_by_role("button", name="ダウンロード", exact=False).click()
            page.set_viewport_size({"width": 320, "height": 900})
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
            page.screenshot(path=str(screenshots / "mobile.png"), full_page=True)
            page.reload()
            assert theme.get_attribute("aria-pressed") == selected
            page.get_by_text("接続済み", exact=True).wait_for(state="attached")
            page.get_by_label("URL", exact=False).fill("file:///invalid-fixture")
            page.get_by_role("button", name="＋ キューに追加").click()
            expect(page.locator("#notice")).to_contain_text("入力を確認してください")
            assert page.get_by_label("URL", exact=False).input_value() == "file:///invalid-fixture"
            page.get_by_role("button", name="詳細", exact=True).click()
            expect(page.locator("#detail-dialog")).to_be_visible()
            page.keyboard.press("Escape")
            expect(page.locator("#detail-dialog")).not_to_be_visible()
            page.get_by_label("URL", exact=False).focus()
            page.keyboard.press("Tab")
            assert page.locator(":focus").get_attribute("id") == "options-toggle"
            expect(page.locator("#container")).not_to_be_visible()
            page.keyboard.press("Enter")
            page.keyboard.press("Tab")
            assert page.locator(":focus").get_attribute("id") == "container"
            page.get_by_label("画像・アルバム").check()
            expect(page.locator("#date-from")).to_be_disabled()
            page.locator("#urls").fill("https://www.pixiv.net/artworks/123")
            page.get_by_label("開始日").fill("2026-11-01")
            page.get_by_label("終了日").fill("2026-11-01")
            page.get_by_label("タイムゾーン").fill("America/New_York")
            with page.expect_response("**/api/v1/profiles") as created:
                page.get_by_role("button", name="＋ キューに追加").click()
            profile = created.value.json()
            assert profile["date_from"] == profile["date_to"] == "2026-11-01"
            assert profile["timezone"] == "America/New_York"
            assert not errors
            browser.close()


def test_browser_queue_updates_in_place_and_keeps_preferences(tmp_path):
    from playwright.sync_api import expect

    errors = []
    with serve(tmp_path) as port, sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            channel="msedge" if sys.platform == "win32" else None, headless=True
        )
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(f"http://127.0.0.1:{port}/#token=browser-fixture")
        page.get_by_text("接続済み", exact=True).wait_for()
        urls = page.get_by_label("URL", exact=False)
        urls.fill("https://example.com/a\nhttps://example.com/b\nhttps://example.com/a\n")
        expect(page.locator("#url-status")).to_have_text("2件（重複1件は除外）")
        with page.expect_response("**/api/v1/batches") as created:
            urls.press("Control+Enter")
        assert len(created.value.request.post_data_json["urls"]) == 2
        expect(page.locator("#queue-list .source-card")).to_have_count(2)
        expect(page.locator("#notice")).to_contain_text("2件をキューに追加しました。")
        expect(page.locator("#notice")).to_contain_text("重複1件は除外しました。")
        assert urls.input_value() == ""
        page.get_by_role("button", name="通知を閉じる").click()
        expect(page.locator("#notice")).to_be_hidden()

        # 変化のない更新ではカードを作り直さず、操作中のフォーカスも失わない。
        page.evaluate(
            """() => {
                document.querySelectorAll('#queue-list .source-card')
                    .forEach(card => { card.dataset.marker = card.dataset.id; });
                window.mutations = 0;
                new MutationObserver(records => { window.mutations += records.length; })
                    .observe(document.getElementById('queue-list'), {childList: true});
            }"""
        )
        cards = page.locator("#queue-list .source-card")
        first, second = cards.nth(0), cards.nth(1)
        first_id, second_id = first.get_attribute("data-id"), second.get_attribute("data-id")
        first.get_by_role("button", name="詳細", exact=True).focus()
        with page.expect_response("**/api/v1/snapshot"):
            page.evaluate("document.getElementById('refresh').click()")
        page.wait_for_timeout(100)
        assert page.evaluate("window.mutations") == 0
        assert page.evaluate("document.activeElement.textContent") == "詳細"
        assert first.get_attribute("data-marker") == first_id

        # 状態が変わったカードだけを差し替え、同じカードの操作へフォーカスを戻す。
        first.get_by_role("button", name="一時停止", exact=True).click()
        expect(first.locator(".state")).to_have_text("一時停止")
        assert first.get_attribute("data-marker") is None
        assert second.get_attribute("data-marker") == second_id
        focused = page.evaluate(
            "[document.activeElement.textContent,"
            " document.activeElement.closest('.source-card').dataset.id]"
        )
        assert focused == ["再開", first_id]

        page.get_by_role("button", name="すべて一時停止").click()
        expect(page.locator("#queue-list .state", has_text="一時停止")).to_have_count(2)
        expect(page.get_by_role("button", name="すべて一時停止")).to_be_disabled()
        page.get_by_role("button", name="すべて再開").click()
        expect(page.locator("#queue-list .state", has_text="待機中")).to_have_count(2)
        expect(page.locator("#notice")).to_contain_text("2件を再開しました。")

        # 保存オプションの選択は再読み込み後も維持する。
        page.get_by_label("画像・アルバム").check()
        page.locator("#options-toggle").click()
        page.get_by_label("取得対象").select_option("all")
        page.reload()
        page.get_by_text("接続済み", exact=True).wait_for(state="attached")
        expect(page.get_by_label("画像・アルバム")).to_be_checked()
        expect(page.locator("#media-policy")).to_have_value("all")
        expect(page.locator("#video-options")).to_be_hidden()
        assert not errors
        browser.close()


def test_browser_settings_hold_credentials_and_session_loss_is_explained(tmp_path):
    from playwright.sync_api import expect

    errors = []
    with serve(tmp_path) as port, sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            channel="msedge" if sys.platform == "win32" else None, headless=True
        )
        context = browser.new_context(viewport={"width": 1280, "height": 900})
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(f"http://127.0.0.1:{port}/#token=browser-fixture")
        page.get_by_text("接続済み", exact=True).wait_for()
        # 起動リンクでの接続直後は再接続の案内を出さない。
        expect(page.locator("#banner")).to_be_hidden()

        # 認証Cookieの管理は設定画面にまとめる。
        page.get_by_role("button", name="設定", exact=True).click()
        expect(page.get_by_role("heading", name="認証Cookie")).to_be_visible()
        cookie = tmp_path / "cookies.txt"
        cookie.write_text(
            "# Netscape HTTP Cookie File\n.example.com\tTRUE\t/\tTRUE\t4102444800\tsid\tvalue\n",
            encoding="utf-8",
        )
        page.get_by_label("表示名").fill("テスト用")
        page.get_by_label("認証ファイル").set_input_files(str(cookie))
        page.get_by_role("button", name="取り込む").click()
        expect(page.locator("#credential-list")).to_contain_text("テスト用 · v1")
        expect(page.locator("#credential option", has_text="テスト用")).to_have_count(1)

        # セッションが無効になったら、理由と復旧方法を常設表示する。
        context.clear_cookies()
        page.get_by_role("button", name="ダウンロード", exact=True).click()
        page.locator("#refresh").click()
        expect(page.locator("#banner")).to_contain_text("起動スクリプトが開くリンク")
        expect(page.locator("#connection")).to_have_text("再接続が必要です")
        assert not errors
        browser.close()
