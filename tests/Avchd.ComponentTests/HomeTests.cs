using Avchd.Pages;
using Bunit;
using Microsoft.AspNetCore.Components.Web;
using Microsoft.JSInterop;

namespace Avchd.ComponentTests;

public class HomeTests : BunitContext
{
    private BunitJSModuleInterop SetUpMedia(bool canWriteFolder = false)
    {
        var module = JSInterop.SetupModule("./js/media.js");
        module.Setup<Home.BrowserCapabilities>("initialize", _ => true)
            .SetResult(new Home.BrowserCapabilities { CanWriteFolder = canWriteFolder });
        module.SetupVoid("dispose").SetVoidResult();
        return module;
    }

    private static List<Home.Clip> Clips() =>
    [
        new() { Id = 0, Name = "first.MTS", Path = "first.MTS" },
        new() { Id = 1, Name = "second.MTS", Path = "second.MTS" }
    ];

    private static AngleSharp.Dom.IElement SelectAllButton(IRenderedComponent<Home> component) =>
        component.FindAll("button").Single(button =>
            button.TextContent is "Select all" or "Deselect all");

    [Theory]
    [InlineData(true, "folder")]
    [InlineData(false, "photos")]
    public void InitializationSelectsSupportedOutputMode(bool canWriteFolder, string expectedMode)
    {
        SetUpMedia(canWriteFolder);

        var component = Render<Home>();

        Assert.False(component.Find("#file-picker").HasAttribute("disabled"));
        Assert.True(component.Find($"#output-mode option[value='{expectedMode}']").HasAttribute("selected"));
        Assert.False(component.Find("#compatibility-mode").HasAttribute("checked"));
        Assert.Equal(canWriteFolder, component.Find("#compatibility-mode").HasAttribute("disabled"));
    }

    [Fact]
    public async Task SelectionCountsAndToggleAllFollowClipSelection()
    {
        SetUpMedia();
        var component = Render<Home>();
        await component.InvokeAsync(() => component.Instance.SetClips(Clips()));

        var convert = component.Find("#convert-button");
        Assert.Equal("Convert selected (0)", convert.TextContent);
        Assert.True(convert.HasAttribute("disabled"));

        component.Find("[data-clip-id='0']").Change(true);
        Assert.Equal("Convert selected (1)", component.Find("#convert-button").TextContent);
        Assert.False(component.Find("#convert-button").HasAttribute("disabled"));

        SelectAllButton(component).Click();
        Assert.Equal("Convert selected (2)", component.Find("#convert-button").TextContent);
        Assert.All(component.FindAll("[data-clip-id]"), checkbox => Assert.True(checkbox.HasAttribute("checked")));
        SelectAllButton(component).Click();
        Assert.Equal("Convert selected (0)", component.Find("#convert-button").TextContent);
        Assert.All(component.FindAll("[data-clip-id]"), checkbox => Assert.False(checkbox.HasAttribute("checked")));
        Assert.True(component.Find("#convert-button").HasAttribute("disabled"));
    }

    [Fact]
    public async Task ScanningAndConversionDisableTheAppropriateControls()
    {
        SetUpMedia();
        var component = Render<Home>();
        await component.InvokeAsync(() => component.Instance.SetClips(Clips()));
        await component.InvokeAsync(() => component.Instance.SetScanning(true, "Scanning"));

        Assert.True(component.Find("#folder-picker").HasAttribute("disabled"));
        Assert.True(component.Find("#file-picker").HasAttribute("disabled"));
        Assert.False(component.Find("[data-clip-id='0']").HasAttribute("disabled"));
        component.Find("[data-clip-id='0']").Change(true);
        Assert.True(component.Find("#convert-button").HasAttribute("disabled"));

        await component.InvokeAsync(() => component.Instance.SetScanning(false, "Ready"));
        Assert.False(component.Find("#convert-button").HasAttribute("disabled"));
        await component.InvokeAsync(() => component.Instance.SetBusy(true, "Converting"));

        Assert.Equal("Converting", component.Find("[role='status']").TextContent);
        Assert.True(component.Find("#file-picker").HasAttribute("disabled"));
        Assert.True(component.Find("#output-mode").HasAttribute("disabled"));
        Assert.True(component.Find("#compatibility-mode").HasAttribute("disabled"));
        Assert.True(component.Find("#convert-button").HasAttribute("disabled"));
        Assert.True(component.Find("[data-clip-id='0']").HasAttribute("disabled"));
        Assert.True(SelectAllButton(component).HasAttribute("disabled"));

        await component.InvokeAsync(() => component.Instance.SetBusy(false, "Finished"));
        Assert.False(component.Find("#file-picker").HasAttribute("disabled"));
        Assert.False(component.Find("#output-mode").HasAttribute("disabled"));
        Assert.False(component.Find("#convert-button").HasAttribute("disabled"));
    }

    [Fact]
    public async Task PreviewActivityShowsCurrentWorkAndClearsAfterScanning()
    {
        SetUpMedia();
        var component = Render<Home>();
        await component.InvokeAsync(() => component.Instance.SetClips(Clips()));
        await component.InvokeAsync(() => component.Instance.BeginScanning());

        Assert.Equal("Reading selected files...", component.Find("label[for='preview-activity']").TextContent);
        Assert.False(component.Find("#preview-activity").HasAttribute("value"));
        Assert.Empty(component.FindAll("#preview-progress"));
        Assert.Empty(component.FindAll("[data-clip-id]"));
        Assert.True(component.Find("#file-picker").HasAttribute("disabled"));

        await component.InvokeAsync(() => component.Instance.SetClips(Clips()));
        Assert.Equal("Generating preview 1 of 2: first.MTS", component.Find("label[for='preview-activity']").TextContent);
        Assert.Equal("0", component.Find("#preview-progress").GetAttribute("value"));

        await component.InvokeAsync(() => component.Instance.UpdatePreview(0, null, "Ready", 1));
        Assert.Equal("Generating preview 2 of 2: second.MTS", component.Find("label[for='preview-activity']").TextContent);
        Assert.Equal("1", component.Find("#preview-progress").GetAttribute("value"));

        await component.InvokeAsync(() => component.Instance.UpdatePreview(1, null, "Ready", 2));
        Assert.Equal("Finishing previews...", component.Find("label[for='preview-activity']").TextContent);
        await component.InvokeAsync(() => component.Instance.SetScanning(false, "Ready"));
        Assert.Empty(component.FindAll("#preview-activity"));
        Assert.Equal("2", component.Find("#preview-progress").GetAttribute("value"));
    }

    [Theory]
    [InlineData(-1, 1)]
    [InlineData(2, 1)]
    [InlineData(0, -1)]
    [InlineData(0, 3)]
    public async Task InvalidPreviewUpdatesPreserveProgressAndReportAnError(int id, int completed)
    {
        SetUpMedia();
        var component = Render<Home>();
        await component.InvokeAsync(() => component.Instance.SetClips(Clips()));
        await component.InvokeAsync(() => component.Instance.UpdatePreview(0, "data:image/jpeg;base64,AQ==", "Ready", 1));

        Assert.Equal("1", component.Find("#preview-progress").GetAttribute("value"));
        Assert.Equal("Ready", component.FindAll(".clip-status")[0].TextContent);
        Assert.Equal("data:image/jpeg;base64,AQ==", component.Find(".thumbnail img").GetAttribute("src"));

        await component.InvokeAsync(() => component.Instance.UpdatePreview(id, null, "Incorrect", completed));

        Assert.Equal("1", component.Find("#preview-progress").GetAttribute("value"));
        Assert.Equal("Ready", component.FindAll(".clip-status")[0].TextContent);
        Assert.Equal("Preview progress is inconsistent. Please select the folder again.",
            component.Find("[role='status']").TextContent);
    }

    [Fact]
    public async Task ExportsShowAvailableActionsAndRemovalFailure()
    {
        var module = SetUpMedia();
        var removal = module.SetupVoid("removeExport", _ => true);
        removal.SetException(new JSException("Storage denied"));
        var component = Render<Home>();
        await component.InvokeAsync(() => component.Instance.SetExports(
        [
            new() { Id = "complete", Name = "complete.mp4", Complete = true, Url = "blob:complete" },
            new() { Id = "incomplete", Name = "partial.mp4", Complete = false }
        ]));

        var exports = component.FindAll(".export");
        Assert.Equal(2, exports.Count);
        Assert.Equal("blob:complete", exports[0].QuerySelector("a")?.GetAttribute("href"));
        Assert.NotNull(exports[0].QuerySelector("[data-share-export='complete']"));
        Assert.Null(exports[1].QuerySelector("a"));
        Assert.Null(exports[1].QuerySelector("[data-share-export]"));
        Assert.Contains("Incomplete conversion", exports[1].TextContent);

        await exports[1].QuerySelector("button")!.ClickAsync(new MouseEventArgs());

        var invocation = Assert.Single(removal.Invocations);
        Assert.Equal("incomplete", invocation.Arguments[0]);
        Assert.Equal("Could not remove temporary export: Storage denied", component.Find("[role='status']").TextContent);
        Assert.Equal(2, component.FindAll(".export").Count);
    }

    [Fact]
    public async Task BulkDownloadIsUnavailableForIncompleteExports()
    {
        SetUpMedia();
        var component = Render<Home>();
        await component.InvokeAsync(() => component.Instance.SetExports(
        [
            new() { Id = "incomplete", Name = "partial.mp4", Complete = false }
        ]));

        Assert.True(component.Find("[data-download-all]").HasAttribute("disabled"));
        Assert.False(component.FindAll("button").Single(button => button.TextContent == "Delete all temp copies").HasAttribute("disabled"));
    }

    [Fact]
    public void InitializationFailureIsReportedAndPickersStayDisabled()
    {
        var module = JSInterop.SetupModule("./js/media.js");
        module.Setup<Home.BrowserCapabilities>("initialize", _ => true).SetException(new JSException("Media unavailable"));
        module.SetupVoid("dispose").SetVoidResult();

        var component = Render<Home>();

        Assert.Equal("Could not load the media tools: Media unavailable", component.Find("[role='status']").TextContent);
        Assert.True(component.Find("#file-picker").HasAttribute("disabled"));
        Assert.True(component.Find("#folder-picker").HasAttribute("disabled"));
    }
}
