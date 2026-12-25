import asyncio
import unittest
from unittest.mock import patch

from app import main


class ProcessingQueueTests(unittest.IsolatedAsyncioTestCase):
    async def test_cancelled_job_does_not_stop_queue_worker(self) -> None:
        queue: asyncio.Queue[str] = asyncio.Queue()
        first = main.Job(id="a" * 36, song_id="b" * 36)
        second = main.Job(id="c" * 36, song_id="d" * 36)
        await queue.put(first.id)
        await queue.put(second.id)

        previous_queue = main.job_queue
        previous_jobs = main.jobs
        previous_active_job_id = main.active_job_id
        main.job_queue = queue
        main.jobs = {first.id: first, second.id: second}

        async def process(job: main.Job) -> None:
            if job.id == first.id:
                job.cancel_requested = True
                main.ensure_not_cancelled(job)

        worker_task = None
        try:
            with patch("app.main.process_job", side_effect=process):
                worker_task = asyncio.create_task(main.process_queue())
                await asyncio.wait_for(queue.join(), timeout=1)
        finally:
            if worker_task is not None:
                worker_task.cancel()
                await asyncio.gather(worker_task, return_exceptions=True)
            main.job_queue = previous_queue
            main.jobs = previous_jobs
            main.active_job_id = previous_active_job_id

        self.assertEqual("cancelled", first.status)
        self.assertEqual("completed", second.status)
        self.assertEqual(100, second.progress)


if __name__ == "__main__":
    unittest.main()
