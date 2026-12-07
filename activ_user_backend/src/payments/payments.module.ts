import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { PaymentsController } from "./payments.controller";
import { PaymentsService } from "./payments.service";
import { RazorpayXService } from "./razorpayx.service";

@Module({
  imports: [AuthModule],
  controllers: [PaymentsController],
  providers: [PaymentsService, RazorpayXService],
  exports: [PaymentsService, RazorpayXService],
})
export class PaymentsModule {}
