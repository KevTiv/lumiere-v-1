-- Temporary rows in the task test transaction. Negative fixture IDs avoid
-- interfering with generated IDs or advancing the imported source sequences.
INSERT INTO lumiere_platform.import_task
  (organization_id,company_id,actor_identity,request_id,conversation_key,request_sha256,
   decision_request,product_vocabulary_revision,state,approved_mode)
SELECT 8001,9001,'private-owner',repeat(token,32),'private',repeat(token,64),
       '{}'::jsonb,revision,'needs_review','prepare_import'
FROM (VALUES ('a',1),('b',3)) fixture(token,revision);

INSERT INTO lumiere_platform.import_review_batch
  (organization_id,company_id,id,title,target_entity,source_file,source_sha256,created_by)
SELECT 8001,9001,id,'private','source_observation','secret.csv',repeat(token,64),'private-owner'
FROM (VALUES (-1,'5'),(-3,'6'),(-4,'7')) fixture(id,token);

INSERT INTO lumiere_platform.import_task_review
  (organization_id,company_id,actor_identity,request_id,batch_id,from_inspection)
SELECT 8001,9001,'private-owner',repeat(token,32),batch,inspection
FROM (VALUES (-1,'a',false),(-3,'b',false),(-4,'b',true)) fixture(batch,token,inspection);

INSERT INTO lumiere_platform.import_review_item
  (organization_id,company_id,batch_id,id,state,source_key,source_json,proposed_json)
SELECT 8001,9001,batch,id,state,id::text,
       jsonb_build_object('productVocabulary',jsonb_build_object(
           'terms',jsonb_build_array('Poulet entier','Poulet entier'),
           'productId','41','revision',CASE WHEN batch=-1 THEN 1 ELSE 3 END
       )), '{}'::jsonb
FROM (VALUES (-1,-1,'confirmed'),(-3,-2,'needs_review'),(-3,-3,'excluded'),
             (-3,-4,'confirmed'),(-3,-5,'confirmed'),(-4,-6,'needs_review')) fixture(batch,id,state);

INSERT INTO lumiere_platform.module_backfill_record
  (organization_id,company_id,id,module,batch_id,item_id,source_revision,source_sha256,
   source_row,source_file,period_start,period_end,facts,created_by)
VALUES (8001,9001,-1,'sales',-3,-4,1,repeat('7',64),1,'secret.csv',current_date,current_date,'{}','private-owner');
INSERT INTO lumiere_platform.module_backfill_review_match
  (organization_id,company_id,batch_id,item_id,source_revision,record_id)
VALUES (8001,9001,-3,-5,1,-1);
