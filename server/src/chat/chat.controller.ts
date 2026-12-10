import { Controller, Post, Body, Sse, Get, Request, Query, Delete, Put } from "@nestjs/common";
import { ChatService } from "./chat.service";
import { CreateChatDto, UpdateChatTitleDto } from "./dto/create-chat.dto";
import { ApiBearerAuth, ApiBody, ApiOperation, ApiQuery, ApiResponse, ApiTags } from "@nestjs/swagger";

@Controller("chat")
@ApiTags("AI相关")
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Post("/createChat")
  @ApiOperation({ summary: "创建对话", description: "创建对话" })
  @ApiBody({ type: CreateChatDto })
  @ApiBearerAuth()
  @ApiResponse({ status: 200, description: "消息id" })
  create(@Body() createChatDto: CreateChatDto, @Request() request) {
    return this.chatService.create(createChatDto, request);
  }

  @Sse("/chatStream")
  @ApiQuery({ name: "chatId", required: true, description: "消息id", type: Number })
  @ApiQuery({
    name: "model",
    required: false,
    description:
      "模型名称，可选三种百炼模型：deepseek-v4.1-flash-1017（默认，最快）、kimi-k3.1-pro（中文与长上下文最强）、glm-5.4（深度推理）；本地 qwen3.5:9b 由 AI_DEFAULT_MODEL 决定默认值",
    type: "enum",
    enum: ["deepseek-v4.1-flash-1017", "kimi-k3.1-pro", "glm-5.4", "qwen3.5:9b"],
  })
  @ApiOperation({ summary: "对话(流式)", description: "对话(流式响应)" })
  @ApiResponse({ status: 200, description: "流式响应" })
  @ApiBearerAuth()
  async stream(@Query("chatId") chatId, @Query("model") model) {
    return this.chatService.createChatStream(chatId, model);
  }

  @Get("/userChatMenu")
  @ApiOperation({ summary: "获取所有消息信息", description: "获取所有消息信息" })
  @ApiBearerAuth()
  async getUserChatMenu(@Request() request) {
    return this.chatService.getUserChatMenu(request);
  }

  @Get("/messagesHistory")
  @ApiQuery({ name: "chatId", required: false, description: "消息id", type: Number })
  @ApiOperation({ summary: "获取消息历史", description: "获取消息历史" })
  @ApiBearerAuth()
  async getMessagesHistory(@Request() request) {
    return this.chatService.getMessagesHistory(request);
  }

  @Delete("/deleteChat")
  @ApiQuery({ name: "chatId", required: false, description: "消息id", type: Number })
  @ApiOperation({ summary: "删除对话", description: "删除对话" })
  @ApiBearerAuth()
  async delete(@Request() request) {
    return this.chatService.deleteChat(request);
  }

  @Delete("/lastAssistant")
  @ApiQuery({ name: "chatId", required: true, description: "消息id", type: Number })
  @ApiOperation({ summary: "删除最后一条助手消息", description: "重新生成前删除最后一条助手消息" })
  @ApiBearerAuth()
  async deleteLastAssistant(@Request() request) {
    return this.chatService.deleteLastAssistant(request);
  }

  @Put("/updateChatTitle")
  @ApiBody({ type: UpdateChatTitleDto })
  @ApiOperation({ summary: "更新标题", description: "更新标题" })
  @ApiBearerAuth()
  async updateChatTitle(@Request() request) {
    return this.chatService.updateChatTitle(request);
  }
}
