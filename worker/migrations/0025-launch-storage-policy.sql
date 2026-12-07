-- Admission and monitoring read the same view against the smaller of the deployment and owner ceilings
-- Persisted settings and account quotas retain their independent owner and recovery history
DROP VIEW starter_storage_policy;
CREATE VIEW starter_storage_policy AS SELECT 50 starter_pool_percent,25 minimum_free_percent;
