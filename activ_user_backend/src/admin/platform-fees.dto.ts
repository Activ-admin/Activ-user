import { Type } from "class-transformer";
import { IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, Min } from "class-validator";

export class PlatformFeeListQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @IsString()
  search?: string;
}

export class PublishPlatformFeeDto {
  @IsInt()
  @Min(0)
  @Max(10_000)
  rateBps!: number;

  @IsOptional()
  @IsDateString()
  effectiveFrom?: string;

  @IsString()
  @IsNotEmpty()
  reason!: string;
}

export class ResetPlatformFeeDto {
  @IsIn(["current", "all"])
  mode!: "current" | "all";

  @IsString()
  @IsNotEmpty()
  reason!: string;
}

