import Anthropic from "@anthropic-ai/sdk";

export async function callLLM(userContent: string, systemPrompt: string, max_tokens : number) : Promise<string>{

    const client = new Anthropic();
    const message = await client.messages.create({
        model: "claude-haiku-4-5-20251001",
        max_tokens: max_tokens,
        system: systemPrompt,
        messages: [
            { role: "user", content: userContent },
        ],
    });

    if (!message.content || message.content.length === 0) {
        throw new Error("AI provider returned no results for query generation.");
    }

    const block = message.content[0];
    const result = block.type === "text" ? block.text : "";

    console.log("[callLLM] raw result:", result);

    return result;
}


// const result = await callLLM('what is captipal of India', "your are ai assistant", 256);
// console.log(result);


// export async function callclaude(usercontentL:string, systemPrompt : string, max_tokens : number) {
//     const client = new Anthropic()
// }