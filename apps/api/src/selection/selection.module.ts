import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SelectionIndexController } from './selection-index.controller';
import { SelectionIndexService } from './selection-index.service';

// W22 选区菜单 P1/P2 · 实体索引模块（角色索引 + 设定词索引）
// 只做只读索引投影：复用 characters / character_aliases / chapter_character_appearances /
// knowledge_entries / knowledge_tags，不新建表、不引入外部依赖。
@Module({
  imports: [AuthModule],
  controllers: [SelectionIndexController],
  providers: [SelectionIndexService],
  exports: [SelectionIndexService]
})
export class SelectionModule {}
