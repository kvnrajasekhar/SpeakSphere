import asyncio
from app.services import projection_dispatcher as module


def test_dispatcher_retries_pending_work_without_another_request(monkeypatch):
    monkeypatch.setattr(module,'RETRY_INTERVAL',0.01)
    calls=[]
    def deliver(mid,limit):
        calls.append(mid)
        return {'pending':len(calls)==1}
    monkeypatch.setattr(module,'retry',deliver)
    monkeypatch.setattr(module,'claim_and_process_invoices',lambda mid,limit: {'pending':False})
    async def check():
        dispatcher=module.ProjectionDispatcher()
        await dispatcher.start()
        dispatcher.wake('tenant')
        try:
            async with asyncio.timeout(2):
                while len(calls)<2:
                    await asyncio.sleep(0.01)
            assert calls==['tenant','tenant']
            assert dispatcher.pending==set()
        finally:
            await dispatcher.close()
        assert dispatcher.task.done()
    asyncio.run(check())
