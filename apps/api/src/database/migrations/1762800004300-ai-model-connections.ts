import type { MigrationInterface, QueryRunner } from 'typeorm';

// 模型配置中心 P1b · ai_model_connections（cURL 模型连接，与 ai_models 一对一）
// 只保存 cURL 条目的规范化请求模板密文与脱敏摘要；普通 Provider 条目没有该行。
// 密文格式 `mcurl:<key_version>:<iv>:<tag>:<ciphertext>`（AES-256-GCM，AAD 绑定 author_id + model_catalog_id）。
export class AiModelConnections1762800004300 implements MigrationInterface {
  name = 'AiModelConnections1762800004300';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "ai_model_connections" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "model_catalog_id" uuid NOT NULL,
        "connection_type" character varying(24) NOT NULL,
        "template_ciphertext" text NOT NULL,
        "key_version" smallint NOT NULL,
        "summary" jsonb NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_ai_model_connections" PRIMARY KEY ("id"),
        CONSTRAINT "uq_ai_model_connections_model_catalog" UNIQUE ("model_catalog_id"),
        CONSTRAINT "fk_ai_model_connections_model_catalog" FOREIGN KEY ("model_catalog_id")
          REFERENCES "ai_models"("id") ON DELETE CASCADE,
        CONSTRAINT "ck_ai_model_connections_type" CHECK ("connection_type" IN ('curl_openai_chat'))
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "ai_model_connections" CASCADE`);
  }
}
