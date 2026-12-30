import { CurrentUser } from '@nestjs/authentication';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { SERVICE_TYPE_KEYS } from '../master-data/master-data.dto.js';
import {
  CreatePricingRuleDto,
  FarePreviewDto,
  UpdatePricingRuleDto,
} from './pricing.dto.js';
import { PricingService } from './pricing.service.js';

/** Fare configuration (SRS §11, Super Admin UI §14). Amounts are paise. */
@ApiTags('admin: pricing')
@ApiBearerAuth()
@Controller({ path: 'admin/pricing-rules', version: '1' })
export class PricingController {
  constructor(private readonly pricing: PricingService) {}

  @Get()
  @RequirePermission('pricing.view')
  @ApiQuery({ name: 'serviceType', required: false, enum: SERVICE_TYPE_KEYS })
  @ApiQuery({ name: 'vehicleCategoryId', required: false })
  @ApiQuery({ name: 'cityId', required: false })
  @ApiQuery({ name: 'corporateAccountId', required: false })
  list(
    @Query('serviceType') serviceType?: string,
    @Query('vehicleCategoryId') vehicleCategoryId?: string,
    @Query('cityId') cityId?: string,
    @Query('corporateAccountId') corporateAccountId?: string,
  ) {
    return this.pricing.list({
      serviceType,
      vehicleCategoryId,
      cityId,
      corporateAccountId,
    });
  }

  /** The fare a trip would get now: which rule applies and the breakdown. */
  @Post('preview')
  @HttpCode(200)
  @RequirePermission('pricing.view')
  @ApiOkResponse({ description: 'The applicable rule and the fare breakdown' })
  @ApiNotFoundResponse({ description: 'No pricing rule applies' })
  preview(@Body() body: FarePreviewDto) {
    return this.pricing.preview(body);
  }

  @Get(':id')
  @RequirePermission('pricing.view')
  @ApiNotFoundResponse()
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.pricing.get(id);
  }

  @Post()
  @RequirePermission('pricing.create')
  create(@Body() body: CreatePricingRuleDto, @CurrentUser() user: AuthUser) {
    return this.pricing.create(body, user);
  }

  /** Includes `isActive: false` to withdraw a rule; changes are audited. */
  @Patch(':id')
  @RequirePermission('pricing.edit')
  @ApiNotFoundResponse()
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdatePricingRuleDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.pricing.update(id, body, user);
  }
}
