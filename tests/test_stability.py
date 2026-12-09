import asyncio


async def test_store_reuses_read_connections_and_closes_them(tmp_path):
    from downloader_tools.store import Store

    store = Store(tmp_path / "app.sqlite3")
    await store.start()
    try:
        for _ in range(20):
            assert (await store.settings())["revision"] >= 0
        # 読み取りスレッド数を超えて接続を作らない。
        assert 1 <= len(store.reader_connections) <= 4
        # 書き込み後の読み取りでも最新の内容を返す。
        await store.set_settings({**await store.settings(), "total_slots": 3})
        assert (await store.settings())["total_slots"] == 3
    finally:
        await store.close()
    assert store.reader_connections == []


async def test_scheduler_loop_error_clears_after_a_healthy_pass(tmp_path):
    from downloader_tools.events import Events
    from downloader_tools.scheduler import Scheduler
    from downloader_tools.store import Store

    store = Store(tmp_path / "data/app.sqlite3")
    await store.start()
    scheduler = Scheduler(store, tmp_path, Events())
    original = store.settings
    calls = 0

    async def flaky():
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("transient")
        return await original()

    store.settings = flaky
    scheduler.task = asyncio.create_task(scheduler.loop())
    try:
        for _ in range(100):
            if scheduler.error:
                break
            await asyncio.sleep(0.02)
        assert scheduler.error == "RuntimeError"
        scheduler.wake.set()
        for _ in range(100):
            if calls >= 2 and scheduler.error is None:
                break
            await asyncio.sleep(0.02)
        assert scheduler.error is None
    finally:
        await scheduler.close()
        await store.close()


def test_append_log_keeps_quota_with_cached_total(tmp_path, monkeypatch):
    from downloader_tools import diagnostics

    monkeypatch.setattr(diagnostics, "LOG_TOTAL_LIMIT", 6000)
    monkeypatch.setattr(diagnostics, "_TOTAL_MARGIN", 0)
    folder = tmp_path / "logs"
    folder.mkdir()
    (folder / "other.log").write_bytes(b"x" * 4000)
    target = folder / "source.log"
    results = [diagnostics.append_log(target, "test", "y" * 100) for _ in range(40)]
    assert results[0] and not results[-1]
    total = sum(p.stat().st_size for p in folder.glob("*.log"))
    assert total <= 6000


async def test_events_replace_oversized_messages_once_for_all_clients():
    from downloader_tools.events import Events

    events = Events()
    async with events.subscribe() as first, events.subscribe() as second:
        events.publish({"type": "progress", "blob": "x" * 5000})
        assert first.get_nowait() == {"type": "refresh"}
        assert second.get_nowait() == {"type": "refresh"}
        events.publish({"type": "progress", "source_id": "a"})
        assert first.get_nowait()["source_id"] == "a"
