import { PipeTransform, UnprocessableEntityException } from '@nestjs/common';
import type { ZodType, ZodTypeDef } from 'zod';

// 第三个泛型显式声明输入为 unknown：允许带 transform / preprocess 的 schema（输入与输出类型不同），
// 例如 query 字符串 "a,b" → string[]。Pipe 接收的本来就是未经校验的原始值。
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T, ZodTypeDef, unknown>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new UnprocessableEntityException({
        message: 'Validation failed',
        details: { field_errors: result.error.flatten().fieldErrors }
      });
    }
    return result.data;
  }
}
