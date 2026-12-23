import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      response.status(status).json(exception.getResponse());
      return;
    }

    if (
      typeof exception === 'object'
      && exception !== null
      && 'type' in exception
      && exception.type === 'entity.too.large'
      && (
        ('status' in exception && exception.status === HttpStatus.PAYLOAD_TOO_LARGE)
        || ('statusCode' in exception && exception.statusCode === HttpStatus.PAYLOAD_TOO_LARGE)
      )
    ) {
      response.status(HttpStatus.PAYLOAD_TOO_LARGE).json({
        statusCode: HttpStatus.PAYLOAD_TOO_LARGE,
        message: 'Payload too large',
      });
      return;
    }

    this.logger.error(`Unhandled exception for ${request.method} ${request.path}.`);
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Internal server error',
    });
  }
}
