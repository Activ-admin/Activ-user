import { Controller, Get, UseGuards } from "@nestjs/common";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { Roles } from "../auth/roles.decorator";
import { RolesGuard } from "../auth/roles.guard";
import { AdminFinanceService } from "./admin-finance.service";

@Controller("admin/finance")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles("ADMIN")
export class AdminFinanceController {
  constructor(private readonly finance: AdminFinanceService) {}

  @Get("operations")
  operations() {
    return this.finance.operations();
  }
}
