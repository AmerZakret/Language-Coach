import { tryTargetLanguage } from '../common/target-language';
import { ReactionDto } from './dto/reaction.dto';
import { AbusePolicy } from '../security/abuse-policy';

import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Header,
  UseGuards,
  Req,
  UseInterceptors,
  UploadedFile,
  Headers,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CommunityService } from './community.service';
import { CreateCommunityPostDto } from './dto/create-community-post.dto';
import { UpdateCommunityPostDto } from './dto/update-community-post.dto';
import { memoryStorage } from 'multer';
import { COMMUNITY_IMAGE_LIMIT } from './community-image.storage';

// Bounded in-memory staging: guards and DTO pipes run before any permanent
// image is created. Content validation and compensation belong to the service.
export const communityMulterOptions = {
  storage: memoryStorage(),
  // Both upload DTOs use flat fields. Opt into Multer's parser bounds before
  // append-field can allocate nested objects or sparse arrays.
  limits: {
    fileSize: COMMUNITY_IMAGE_LIMIT,
    files: 1,
    fields: 10,
    fieldSize: 16 * 1024,
    parts: 11,
    fieldNameSize: 100,
    fieldNestingDepth: 0,
    fieldArrayIndexLimit: 0,
  },
};

@Controller('community/posts')
@UseGuards(JwtAuthGuard)
export class CommunityController {
  constructor(private readonly communityService: CommunityService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async getFeed(
    @Query('page') page: string,
    @Query('cursor') cursor: string,
    @Query('limit') limit: string,
    @Query('language') language: string,
    @Req()
    req: { user: { id: string; name?: string; blockedUserIds?: string[] } },
  ) {
    if (
      language !== undefined &&
      (typeof language !== 'string' || language.length > 40)
    ) {
      throw new BadRequestException('Invalid language filter.');
    }
    const pageNum = page === undefined ? 1 : Number(page);
    const limitNum = limit === undefined ? 10 : Number(limit);
    if (
      !Number.isInteger(pageNum) ||
      pageNum < 1 ||
      pageNum > 10000 ||
      !Number.isInteger(limitNum) ||
      limitNum < 1 ||
      limitNum > 50
    )
      throw new BadRequestException('Invalid pagination.');
    if (
      cursor !== undefined &&
      (typeof cursor !== 'string' || !cursor || page !== undefined)
    )
      throw new BadRequestException('Invalid cursor.');
    const userId = req.user.id;
    return this.communityService.findAll(
      userId,
      pageNum,
      limitNum,
      language,
      cursor,
      req.user.blockedUserIds,
    );
  }

  @Post()
  @AbusePolicy('community-write')
  @UseInterceptors(FileInterceptor('image', communityMulterOptions))
  async createPost(
    @Body() dto: CreateCommunityPostDto,
    @Req() req: { user: { id: string; name?: string } },
    @Headers('x-idempotency-key') operationId?: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const userId = req.user.id;
    const userName = req.user.name || 'Guest User';

    return this.communityService.create(
      userId,
      userName,
      dto.learningLanguage,
      dto.text,
      file,
      operationId,
    );
  }

  @Put(':id')
  @AbusePolicy('community-write')
  @UseInterceptors(FileInterceptor('image', communityMulterOptions))
  async updatePost(
    @Param('id') id: string,
    @Body() dto: UpdateCommunityPostDto,
    @Req() req: { user: { id: string; name?: string } },
    @Headers('x-idempotency-key') operationId?: string,
    @UploadedFile() file?: Express.Multer.File,
  ): Promise<Record<string, unknown> & { learningLanguage: string }> {
    const userId = req.user.id;

    // Parse removeImage as boolean
    const removeImageVal =
      dto.removeImage === 'true' || dto.removeImage === true;

    const post = await this.communityService.update(
      id,
      userId,
      dto.text,
      removeImageVal,
      file,
      operationId,
      dto.expectedRevision,
    );
    return {
      ...post,
      learningLanguage:
        tryTargetLanguage(post.learningLanguage) ?? post.learningLanguage,
    };
  }

  @Delete(':id')
  @AbusePolicy('community-write')
  async deletePost(
    @Param('id') id: string,
    @Req() req: { user: { id: string; name?: string } },
    @Headers('x-idempotency-key') operationId: string,
    @Headers('x-resource-revision') revision: string,
  ) {
    const userId = req.user.id;
    return this.communityService.delete(
      id,
      userId,
      operationId,
      revision === undefined ? undefined : Number(revision),
    );
  }

  @Post(':id/like')
  @AbusePolicy('reaction')
  async setLike(
    @Param('id') id: string,
    @Req() req: { user: { id: string; name?: string } },
    @Body() dto: ReactionDto,
    @Headers('x-idempotency-key') operationId: string,
  ) {
    const userId = req.user.id;
    return this.communityService.setLike(id, userId, dto.liked, operationId);
  }
}
