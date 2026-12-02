import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class OtpRequestDto {
  @ApiProperty({
    description: 'Mobile number with country code',
    example: '+919876543210',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  mobile!: string;
}

export class OtpVerifyDto extends OtpRequestDto {
  @ApiProperty({ example: '482913' })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;

  @ApiPropertyOptional({
    description:
      'Name for a new customer account (ignored for existing accounts)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  fullName?: string;
}
