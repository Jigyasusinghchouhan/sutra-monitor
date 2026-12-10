// Package provider implements the Sutra Monitor Terraform provider.
package provider

import (
	"context"
	"os"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/provider"
	"github.com/hashicorp/terraform-plugin-framework/provider/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/types"
	"github.com/sutra-monitor/terraform-provider-sutra/internal/client"
)

type sutraProvider struct{ version string }

func New(version string) func() provider.Provider {
	return func() provider.Provider { return &sutraProvider{version: version} }
}

type providerModel struct {
	URL   types.String `tfsdk:"url"`
	Token types.String `tfsdk:"token"`
}

func (p *sutraProvider) Metadata(_ context.Context, _ provider.MetadataRequest, resp *provider.MetadataResponse) {
	resp.TypeName = "sutra"
	resp.Version = p.version
}

func (p *sutraProvider) Schema(_ context.Context, _ provider.SchemaRequest, resp *provider.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manage Sutra Monitor with a personal API token.",
		Attributes: map[string]schema.Attribute{
			"url":   schema.StringAttribute{Optional: true, Description: "Monitor base URL. Defaults to $SUTRA_URL."},
			"token": schema.StringAttribute{Optional: true, Sensitive: true, Description: "Personal API token (sutra_pat_...). Defaults to $SUTRA_TOKEN."},
		},
	}
}

func resolve(c providerModel) (url, token string, diags diag.Diagnostics) {
	url, token = os.Getenv("SUTRA_URL"), os.Getenv("SUTRA_TOKEN")
	if !c.URL.IsNull() && !c.URL.IsUnknown() {
		url = c.URL.ValueString()
	}
	if !c.Token.IsNull() && !c.Token.IsUnknown() {
		token = c.Token.ValueString()
	}
	if url == "" {
		diags.AddError("Missing url", "Set the provider `url` or SUTRA_URL.")
	}
	if token == "" {
		diags.AddError("Missing token", "Set the provider `token` or SUTRA_TOKEN (a personal API token, sutra_pat_...).")
	}
	return
}

func (p *sutraProvider) Configure(ctx context.Context, req provider.ConfigureRequest, resp *provider.ConfigureResponse) {
	var cfg providerModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &cfg)...)
	if resp.Diagnostics.HasError() {
		return
	}
	url, token, d := resolve(cfg)
	resp.Diagnostics.Append(d...)
	if resp.Diagnostics.HasError() {
		return
	}
	c := client.New(url, token)
	resp.DataSourceData, resp.ResourceData = c, c
}

func (p *sutraProvider) Resources(context.Context) []func() resource.Resource {
	return []func() resource.Resource{NewServerResource, NewCheckResource, NewChannelResource}
}

func (p *sutraProvider) DataSources(context.Context) []func() datasource.DataSource {
	return []func() datasource.DataSource{NewServersDataSource}
}

func clientFrom(data any, diags *diag.Diagnostics) *client.Client {
	if data == nil {
		return nil
	}
	c, ok := data.(*client.Client)
	if !ok {
		diags.AddError("Unexpected provider data", "expected *client.Client")
	}
	return c
}
