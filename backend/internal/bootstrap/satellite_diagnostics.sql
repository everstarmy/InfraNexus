ALTER TABLE mon_executor ADD COLUMN backlog_since timestamptz, ADD COLUMN queue_delta bigint;
ALTER TABLE mon_executor ADD CONSTRAINT mon_executor_queue_nonnegative CHECK(queue_depth>=0);
