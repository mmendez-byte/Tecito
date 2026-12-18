-- Entrega del candidato a Syncro (contrato v1). Lo escribe el consumidor de la cola.
ALTER TABLE conversaciones ADD COLUMN syncro_ok TEXT;
ALTER TABLE conversaciones ADD COLUMN syncro_id TEXT;
ALTER TABLE conversaciones ADD COLUMN ruc TEXT;
ALTER TABLE conversaciones ADD COLUMN referencia TEXT;
