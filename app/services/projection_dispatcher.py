"""Retry durable tenant jobs while this instance is active; recover on next authenticated access."""
import asyncio
import logging

from app.services.firestore_projection import retry
from app.services.invoice_worker import claim_and_process_invoices

logger = logging.getLogger(__name__)
RETRY_INTERVAL = 5


class ProjectionDispatcher:
    def __init__(self):
        self.loop = None
        self.pending = set()
        self.task = None

    async def start(self):
        self.loop = asyncio.get_running_loop()
        self.task = asyncio.create_task(self.run())

    def wake(self, merchant_id):
        if self.loop and not self.loop.is_closed():
            self.loop.call_soon_threadsafe(self.pending.add, str(merchant_id))

    async def run(self):
        while True:
            await asyncio.sleep(RETRY_INTERVAL)
            for merchant_id in tuple(self.pending):
                self.pending.discard(merchant_id)
                try:
                    proj_result = await asyncio.to_thread(retry, merchant_id, limit=10)
                    inv_result = await asyncio.to_thread(claim_and_process_invoices, merchant_id, limit=10)
                    if proj_result['pending'] or inv_result['pending']:
                        self.pending.add(merchant_id)
                except Exception as exc:
                    logger.warning('Outbox retry failed (%s)', type(exc).__name__)
                    self.pending.add(merchant_id)

    async def close(self):
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        self.loop = None
        self.pending.clear()


dispatcher = ProjectionDispatcher()
