import { Prisma } from "@outcomego/db";

export { assetIdFromReference, lockAssetReferences } from "@outcomego/db";

/** The same authoritative query serves the initial scan and each locked unlink recheck. */
export const referencedAssetIdsSql = Prisma.sql`
  WITH durable_references AS (
    SELECT candidate #>> '{}' AS reference
    FROM "outcomego_outcome_human_receipt" AS receipt
    CROSS JOIN LATERAL jsonb_path_query(receipt."assetRefs", '$[*]'::jsonpath) AS candidate
    WHERE jsonb_typeof(candidate) = 'string'
    UNION ALL
    SELECT evidence."sourceRef" AS reference
    FROM "outcomego_outcome_evidence" AS evidence
    WHERE evidence."sourceType" IN ('asset', 'knowledge', 'file')
    UNION ALL
    SELECT candidate #>> '{}' AS reference
    FROM "outcomego_outcome_human_action_card" AS card
    CROSS JOIN LATERAL jsonb_path_query(card."references", '$[*].sourceRef'::jsonpath) AS candidate
    WHERE jsonb_typeof(candidate) = 'string'
    UNION ALL
    SELECT candidate #>> '{}' AS reference
    FROM "outcomego_outcome_human_receipt" AS receipt
    CROSS JOIN LATERAL jsonb_path_query(receipt."payload", '$.references[*].sourceRef'::jsonpath) AS candidate
    WHERE jsonb_typeof(candidate) = 'string'
  )
  SELECT DISTINCT "assetId" FROM (
    SELECT candidate #>> '{}' AS "assetId"
    FROM "outcomego_channel_message" AS message
    CROSS JOIN LATERAL jsonb_path_query(
      coalesce(message."metadata", '{}'::jsonb),
      '$.**.assetId'::jsonpath
    ) AS candidate
    WHERE jsonb_typeof(candidate) = 'string'
    UNION ALL
    SELECT candidate #>> '{}' AS "assetId"
    FROM "outcomego_outcome" AS outcome
    CROSS JOIN LATERAL jsonb_path_query(outcome.attachments, '$[*].assetId'::jsonpath) AS candidate
    WHERE jsonb_typeof(candidate) = 'string'
    UNION ALL
    SELECT output."assetRef"->>'assetId' AS "assetId"
    FROM "outcomego_outcome_output" AS output
    WHERE output."assetRef" IS NOT NULL AND jsonb_typeof(output."assetRef"->'assetId') = 'string'
    UNION ALL
    SELECT entry."assetId"
    FROM "outcomego_library_entry" AS entry
    WHERE entry."sourceKind" = 'direct_upload' AND entry."assetId" IS NOT NULL
    UNION ALL
    SELECT right(reference, 64) AS "assetId"
    FROM durable_references
    WHERE reference ~ '^(asset:|file:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}:[0-9]+:asset:)[a-f0-9]{64}$'
  ) AS candidates
`;
