import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsEnum, IsOptional, IsString, IsUUID } from 'class-validator';
import { PostType } from '../../../common/enums/post-type.enum';

export class CreateGroupPostDto {
  @ApiPropertyOptional({
    description: 'Text content of the group post',
    example: 'Assalamu Alaikum wa Rahmatullah, sharing a daily reflection for our group members.',
  })
  @IsOptional()
  @IsString()
  content?: string;

  @ApiPropertyOptional({
    description: 'Type of post',
    enum: PostType,
    default: PostType.TEXT,
  })
  @IsOptional()
  @IsEnum(PostType)
  type?: PostType = PostType.TEXT;

  @ApiPropertyOptional({ description: 'Attached media image URLs' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mediaUrls?: string[];

  @ApiPropertyOptional({ description: 'Media layout or background tag (COLLAGE, SWIPE, BG:*)' })
  @IsOptional()
  @IsString()
  mediaLayout?: string;

  @ApiPropertyOptional({ description: 'Feeling ID attached to post' })
  @IsOptional()
  @IsString()
  feeling?: string;

  @ApiPropertyOptional({
    description: 'Referenced Dua UUID if type is DUA',
    example: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
  })
  @IsOptional()
  @IsUUID()
  duaId?: string;

  @ApiPropertyOptional({ description: 'Embedded Dua payload to create alongside group post' })
  @IsOptional()
  duaData?: {
    title?: string;
    transliteration?: string;
    meaning?: string;
    meaningBangla?: string;
    fadilah?: string;
    arabicText?: string;
  };

  @ApiPropertyOptional({ description: 'Referenced Blood Request UUID if type is BLOOD_REQUEST' })
  @IsOptional()
  @IsString()
  bloodRequestId?: string;

  @ApiPropertyOptional({ description: 'Embedded Blood Request payload to create alongside group post' })
  @IsOptional()
  bloodRequestData?: {
    patientName: string;
    patientAge?: number;
    problem?: string;
    bloodGroup: any;
    units?: number;
    hospitalName: string;
    location: string;
    contactNumber: string;
    alternateContact?: string;
    neededDate: string | Date;
    forMyself?: boolean;
  };
}
