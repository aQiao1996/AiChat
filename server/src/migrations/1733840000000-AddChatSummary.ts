import { MigrationInterface, QueryRunner } from "typeorm";

export class AddChatSummary1733840000000 implements MigrationInterface {
  name = "AddChatSummary1733840000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE \`chat\`
      ADD COLUMN \`summary\` text NULL COMMENT '历史对话摘要（压缩记忆）' AFTER \`title\`
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE \`chat\`
      DROP COLUMN \`summary\`
    `);
  }
}
