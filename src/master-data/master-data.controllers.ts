import { CurrentUser, Public } from '@nestjs/authentication';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { RequirePermission } from '../access/permission.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { ServiceType, VehicleCategory } from '../database/schema.js';
import {
  CreateCityDto,
  CreateVehicleCategoryDto,
  SERVICE_TYPE_KEYS,
  UpdateCityDto,
  UpdateServiceTypeDto,
  UpdateVehicleCategoryDto,
} from './master-data.dto.js';
import { MasterDataService } from './master-data.service.js';

const serviceTypeView = ({
  createdAt: _c,
  updatedAt: _u,
  ...rest
}: ServiceType) => rest;
const vehicleCategoryView = ({
  createdAt: _c,
  updatedAt: _u,
  ...rest
}: VehicleCategory) => rest;

/** Active master data for the customer website and apps (booking form). */
@Public()
@ApiTags('master data')
@Controller({ version: '1' })
export class PublicMasterDataController {
  constructor(private readonly masterData: MasterDataService) {}

  @Get('service-types')
  async serviceTypes() {
    const rows = await this.masterData.listServiceTypes(true);
    return rows.map(({ key, name, description, minLeadMinutes }) => ({
      key,
      name,
      description,
      minLeadMinutes,
    }));
  }

  @Get('vehicle-categories')
  async vehicleCategories() {
    const rows = await this.masterData.listVehicleCategories(true);
    return rows.map(
      ({
        id,
        name,
        examples,
        seatingCapacity,
        luggageCapacity,
        hasAc,
        fuelTypes,
        imageUrl,
      }) => ({
        id,
        name,
        examples,
        seatingCapacity,
        luggageCapacity,
        hasAc,
        fuelTypes,
        imageUrl,
      }),
    );
  }

  @Get('cities')
  @ApiQuery({ name: 'serviceType', required: false, enum: SERVICE_TYPE_KEYS })
  async cities(@Query('serviceType') serviceType?: string) {
    const rows = await this.masterData.listCities(true, serviceType);
    return rows.map(
      ({
        id,
        name,
        state,
        countryCode,
        latitude,
        longitude,
        serviceTypes,
      }) => ({
        id,
        name,
        state,
        countryCode,
        latitude,
        longitude,
        serviceTypes,
      }),
    );
  }
}

/** Master data management for staff (SRS §24, Super Admin UI §11-13). */
@ApiTags('admin: master data')
@ApiBearerAuth()
@Controller({ path: 'admin', version: '1' })
export class AdminMasterDataController {
  constructor(private readonly masterData: MasterDataService) {}

  // Service types: seeded by the app, edit only.

  @Get('service-types')
  @RequirePermission('master_data.view')
  async serviceTypes() {
    return (await this.masterData.listServiceTypes(false)).map(serviceTypeView);
  }

  @Patch('service-types/:key')
  @RequirePermission('master_data.edit')
  @ApiNotFoundResponse()
  async updateServiceType(
    @Param('key') key: string,
    @Body() body: UpdateServiceTypeDto,
    @CurrentUser() user: AuthUser,
  ) {
    return serviceTypeView(
      await this.masterData.updateServiceType(key, body, user),
    );
  }

  // Vehicle categories.

  @Get('vehicle-categories')
  @RequirePermission('master_data.view')
  async vehicleCategories() {
    return (await this.masterData.listVehicleCategories(false)).map(
      vehicleCategoryView,
    );
  }

  @Get('vehicle-categories/:id')
  @RequirePermission('master_data.view')
  @ApiNotFoundResponse()
  async vehicleCategory(@Param('id', ParseUUIDPipe) id: string) {
    return vehicleCategoryView(await this.masterData.getVehicleCategory(id));
  }

  @Post('vehicle-categories')
  @RequirePermission('master_data.create')
  @ApiConflictResponse({ description: 'A category with that name exists' })
  async createVehicleCategory(
    @Body() body: CreateVehicleCategoryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return vehicleCategoryView(
      await this.masterData.createVehicleCategory(body, user),
    );
  }

  @Patch('vehicle-categories/:id')
  @RequirePermission('master_data.edit')
  @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'A category with that name exists' })
  async updateVehicleCategory(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateVehicleCategoryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return vehicleCategoryView(
      await this.masterData.updateVehicleCategory(id, body, user),
    );
  }

  // Cities.

  @Get('cities')
  @RequirePermission('master_data.view')
  cities() {
    return this.masterData.listCities(false);
  }

  @Get('cities/:id')
  @RequirePermission('master_data.view')
  @ApiNotFoundResponse()
  city(@Param('id', ParseUUIDPipe) id: string) {
    return this.masterData.getCity(id);
  }

  @Post('cities')
  @RequirePermission('master_data.create')
  @ApiConflictResponse({
    description: 'A city with that name and state exists',
  })
  createCity(@Body() body: CreateCityDto, @CurrentUser() user: AuthUser) {
    return this.masterData.createCity(body, user);
  }

  @Patch('cities/:id')
  @RequirePermission('master_data.edit')
  @ApiNotFoundResponse()
  @ApiConflictResponse({
    description: 'A city with that name and state exists',
  })
  updateCity(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateCityDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.masterData.updateCity(id, body, user);
  }
}
