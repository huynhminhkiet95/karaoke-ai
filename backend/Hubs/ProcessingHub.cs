using Microsoft.AspNetCore.SignalR;

namespace Karaoke.Api.Hubs;

public sealed class ProcessingHub : Hub
{
    public Task SubscribeToJob(Guid jobId) =>
        Groups.AddToGroupAsync(Context.ConnectionId, JobGroup(jobId));

    public Task UnsubscribeFromJob(Guid jobId) =>
        Groups.RemoveFromGroupAsync(Context.ConnectionId, JobGroup(jobId));

    public static string JobGroup(Guid jobId) => $"job:{jobId:N}";
}
