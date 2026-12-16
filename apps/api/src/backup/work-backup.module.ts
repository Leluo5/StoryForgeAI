import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { WorkBackupController } from './work-backup.controller';
import { WorkBackupService } from './work-backup.service';

// W25b F6 §2.13 作品备份：只读写数据库与本地备份目录，不依赖其它业务模块
@Module({
  imports: [AuthModule],
  controllers: [WorkBackupController],
  providers: [WorkBackupService],
  exports: [WorkBackupService]
})
export class WorkBackupModule {}
