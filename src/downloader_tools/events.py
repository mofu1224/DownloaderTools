import asyncio
import json
from contextlib import asynccontextmanager


class Events:
    def __init__(self):
        self.clients: set[asyncio.Queue] = set()
        self.refresh_pending = False

    @asynccontextmanager
    async def subscribe(self):
        queue: asyncio.Queue = asyncio.Queue(256)
        self.clients.add(queue)
        try:
            yield queue
        finally:
            self.clients.discard(queue)

    def publish(self, event: dict):
        if event["type"] == "refresh":
            if not self.refresh_pending and self.clients:
                self.refresh_pending = True

                def flush():
                    self.refresh_pending = False
                    self.broadcast({"type": "refresh"})

                asyncio.get_running_loop().call_later(0.25, flush)
            return
        self.broadcast(event)

    def broadcast(self, event):
        if not self.clients:
            return
        # 単一Source通知は64KiB未満。大きな通知は再取得の合図へ置き換え、API snapshotは別送する。
        # 直列化はクライアント数によらず1回だけ行う。
        if event["type"] != "refresh" and len(json.dumps(event)) > 4096:
            event = {"type": "refresh"}
        for queue in list(self.clients):
            if queue.qsize() >= 256:
                # 追従できないクライアントは切断し、再接続時のsnapshotで復元させる。
                self.clients.discard(queue)
                while not queue.empty():
                    queue.get_nowait()
                queue.put_nowait(None)
            else:
                queue.put_nowait(event)
