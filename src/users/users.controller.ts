import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';
import { LimitsService } from '../limits/limits.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UsersService } from './users.service';

@ApiTags('Users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly limits: LimitsService,
  ) {}

  @Get('me')
  @ApiOperation({ summary: "The signed-in user's profile, including KYC status" })
  me(@CurrentUser() user: AuthUser) {
    return this.usersService.findById(user.id);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Update first name, last name or phone' })
  update(@CurrentUser() user: AuthUser, @Body() dto: UpdateProfileDto) {
    return this.usersService.update(user.id, dto);
  }

  @Get('me/limits')
  @ApiOperation({ summary: 'Tier limits for this user (depend on KYC) and how much is used today' })
  myLimits(@CurrentUser() user: AuthUser) {
    return this.limits.summary(user.id);
  }
}
