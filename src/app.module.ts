import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ChemicalSamplesModule } from './chemical-samples/chemical-samples.module';
import { UsersModule } from './users/users.module';
import { RedisModule } from './redis/redis.module';
import { ChemicalSample } from './chemical-samples/entities/chemical-sample.entity';
import { User } from './chemical-samples/entities/user.entity';
import { SampleLike } from './chemical-samples/entities/sample-like.entity';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      host: process.env.DB_HOST || 'localhost',
      port: Number(process.env.DB_PORT || 5432),
      username: 'postgres',
      password: 'postgres',
      database: process.env.DB_NAME || 'chemistry_db',
      entities: [ChemicalSample, User, SampleLike],
      synchronize: process.env.DB_SYNCHRONIZE !== 'false',
    }),
    RedisModule,
    ChemicalSamplesModule,
    UsersModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
